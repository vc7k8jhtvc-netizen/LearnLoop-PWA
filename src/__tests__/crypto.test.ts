import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PBKDF2_ITERATIONS,
  MAX_DECOMPRESSED_BYTES,
  MAX_ITERATIONS,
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

  it('compresses large payloads into v2 gzip envelopes, rejects compression header tampering, and stays backward-compatible with v1', async () => {
    const large = createEmptyProgress()
    large.updatedAt = 1700000999000
    for (let i = 1; i <= 25; i++) {
      const runId = `run_${i}`
      large.settledRuns[runId] = {
        id: runId,
        subjectCode: 'fire_technical',
        title: `2026年真题卷 第${i}轮模拟`,
        subtitle: '技术实务 · 共 2 题',
        scopeKind: 'annual',
        mode: 'exam',
        questionIds: [903662, 903663],
        items: [
          {
            questionId: 903662,
            canonicalId: 903662,
            selected: ['A'],
            correctOptionIds: ['A'],
            outcome: 'correct',
            earnedScore: 1,
            maxScore: 1,
            note: '甲类厂房泄压设施应采用轻质屋面板、轻质墙体和易于泄压的门窗。',
            noteUpdatedAt: 1700000999000,
          },
          {
            questionId: 903663,
            canonicalId: 903663,
            selected: ['B'],
            correctOptionIds: ['A', 'B'],
            outcome: 'omission',
            earnedScore: 0.5,
            maxScore: 2,
            note: '多选题需要留意防烟分区与挡烟垂壁高度要求。',
            noteUpdatedAt: 1700000999000,
          },
        ],
        totalScore: 1.5,
        maxScore: 3,
        correctCount: 1,
        omissionCount: 1,
        wrongCount: 0,
        skippedCount: 0,
        startedAt: 1700000900000,
        settledAt: 1700000990000,
        updatedAt: 1700000999000,
      }
    }

    const v2Gzip = await encryptProgress(large, 'MySecretPass#2026', 10_000)
    const v1Plain = await encryptProgress(large, 'MySecretPass#2026', 10_000, {
      compression: 'none',
    })

    expect(isEncryptedEnvelope(v2Gzip)).toBe(true)
    expect(v2Gzip.version).toBe(2)
    expect(v2Gzip.compression).toBe('gzip')
    expect(v1Plain.version).toBe(1)
    expect(v1Plain.compression).toBeUndefined()
    expect(v2Gzip.ciphertext.length).toBeLessThan(v1Plain.ciphertext.length * 0.5)

    // Both v2 compressed and v1 legacy envelopes decrypt to the exact snapshot
    await expect(decryptProgress(v2Gzip, 'MySecretPass#2026')).resolves.toEqual(large)
    await expect(decryptProgress(v1Plain, 'MySecretPass#2026')).resolves.toEqual(large)

    // Tampering v2 compression header fails AES-GCM AAD check
    await expect(
      decryptProgress({ ...v2Gzip, compression: 'none' }, 'MySecretPass#2026'),
    ).rejects.toThrow(/口令错误|损坏/)

    // Invalid version/compression combination rejected by isEncryptedEnvelope
    expect(isEncryptedEnvelope({ ...v1Plain, compression: 'gzip' })).toBe(false)
    expect(isEncryptedEnvelope({ ...v2Gzip, compression: undefined })).toBe(false)
  })

  it('enforces tightened MAX_ITERATIONS (2_000_000) and rejects oversized uncompressed v1/v2 ciphertext payloads (P2-4)', async () => {
    expect(MAX_ITERATIONS).toBe(2_000_000)
    const progress = createEmptyProgress()
    await expect(encryptProgress(progress, 'MySecretPass#2026', 2_000_001)).rejects.toThrow(
      /迭代次数/,
    )

    const validEnv = await encryptProgress(progress, 'MySecretPass#2026', 10_000, {
      compression: 'none',
    })
    await expect(
      decryptProgress({ ...validEnv, iterations: 2_000_001 }, 'MySecretPass#2026'),
    ).rejects.toThrow(/安全范围/)

    // Oversized uncompressed v1 and v2 (compression: 'none') base64 payloads must be rejected before decoding
    const oversizedLen = Math.ceil((MAX_DECOMPRESSED_BYTES + 16) / 3) * 4 + 4
    const oversizedCiphertext = 'A'.repeat(oversizedLen)
    await expect(
      decryptProgress({ ...validEnv, ciphertext: oversizedCiphertext }, 'MySecretPass#2026'),
    ).rejects.toThrow(/安全限制/)
    await expect(
      decryptProgress(
        { ...validEnv, version: 2, compression: 'none', ciphertext: oversizedCiphertext },
        'MySecretPass#2026',
      ),
    ).rejects.toThrow(/安全限制/)
  })
})
