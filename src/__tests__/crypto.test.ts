import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PBKDF2_ITERATIONS,
  MIN_SYNC_PASSPHRASE_LENGTH,
  decryptProgress,
  encryptProgress,
  isEncryptedEnvelope,
  normalizeSyncPassphrase,
} from '../lib/crypto'
import { createEmptyProgress } from '../lib/merge'
import type { SyncableProgress } from '../types'

describe('client-side progress encryption', () => {
  it('encrypts and decrypts a progress snapshot round-trip with PBKDF2 + AES-256-GCM', async () => {
    const progress: SyncableProgress = {
      ...createEmptyProgress(),
      updatedAt: 1700000123456,
      questionNotes: {
        '903662': {
          canonicalId: 903662,
          text: '甲类厂房泄压设施应优先采用轻质屋面板和轻质墙体',
          updatedAt: 1700000123456,
        },
      },
      promptTemplate: {
        text: '请重点分析规范条文与陷阱词',
        updatedAt: 1700000123000,
      },
    }

    const envelope = await encryptProgress(progress, 'MySecretPass#2026', 10_000)
    expect(isEncryptedEnvelope(envelope)).toBe(true)
    expect(JSON.stringify(envelope)).not.toContain('甲类厂房泄压设施')
    expect(JSON.stringify(envelope)).not.toContain('请重点分析规范条文')

    const decrypted = await decryptProgress(envelope, 'MySecretPass#2026')
    expect(decrypted).toEqual(progress)
  })

  it('rejects wrong passphrase and tampered ciphertext', async () => {
    const progress = createEmptyProgress()
    progress.questionNotes['1'] = { canonicalId: 1, text: '机密笔记', updatedAt: 100 }
    const envelope = await encryptProgress(progress, 'CorrectPass123', 10_000)

    await expect(decryptProgress(envelope, 'WrongPass123')).rejects.toThrow(/口令错误/)

    // Flip a character in the middle of the base64 ciphertext
    const chars = envelope.ciphertext.split('')
    const mid = Math.floor(chars.length / 2)
    chars[mid] = chars[mid] === 'A' ? 'B' : 'A'
    const tampered = { ...envelope, ciphertext: chars.join('') }

    await expect(decryptProgress(tampered, 'CorrectPass123')).rejects.toThrow(/口令错误|损坏/)
  })

  it('enforces minimum passphrase length and rejects blank-only or whitespace-padded passphrases', async () => {
    const progress = createEmptyProgress()
    await expect(encryptProgress(progress, 'short')).rejects.toThrow(
      new RegExp(String(MIN_SYNC_PASSPHRASE_LENGTH)),
    )
    await expect(encryptProgress(progress, '        ')).rejects.toThrow(/空白|至少/)
    await expect(encryptProgress(progress, 'a       ')).rejects.toThrow(/空白|至少/)
    expect(DEFAULT_PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(210_000)
  })

  it('rejects envelopes with invalid decoded salt or iv byte lengths', async () => {
    const progress = createEmptyProgress()
    const envelope = await encryptProgress(progress, 'CorrectPass123', 10_000)
    await expect(
      decryptProgress({ ...envelope, iv: btoa('short') }, 'CorrectPass123'),
    ).rejects.toThrow(/长度异常|损坏/)
    await expect(
      decryptProgress({ ...envelope, salt: btoa('short') }, 'CorrectPass123'),
    ).rejects.toThrow(/长度异常|损坏/)
  })

  it('trims leading/trailing whitespace consistently across encryptProgress and decryptProgress', async () => {
    const progress = createEmptyProgress()
    progress.questionNotes['903662'] = {
      canonicalId: 903662,
      text: '修剪首尾空白回归测试',
      updatedAt: 100,
    }

    expect(normalizeSyncPassphrase('  abcdefgh  ')).toBe('abcdefgh')
    const envelope = await encryptProgress(progress, 'abcdefgh ', 10_000)
    const decryptedTrimmed = await decryptProgress(envelope, 'abcdefgh')
    const decryptedPadded = await decryptProgress(envelope, '  abcdefgh\t')

    expect(decryptedTrimmed).toEqual(progress)
    expect(decryptedPadded).toEqual(progress)

    const envelopeFromPadded = await encryptProgress(progress, '  abcdefgh  ', 10_000)
    await expect(decryptProgress(envelopeFromPadded, 'abcdefgh')).resolves.toEqual(progress)
  })
})
