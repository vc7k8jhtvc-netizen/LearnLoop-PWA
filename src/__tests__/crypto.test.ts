import zlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PBKDF2_ITERATIONS,
  ENCRYPTED_PROGRESS_FORMAT,
  assessSyncPassphraseStrength,
  MAX_DECOMPRESSED_BYTES,
  MAX_ENCRYPT_PLAINTEXT_BYTES,
  MAX_ITERATIONS,
  MIN_SYNC_PASSPHRASE_LENGTH,
  type EncryptedProgressEnvelope,
  decryptProgress,
  decryptProgressWithReport,
  encryptProgress,
  formatByteSize,
  isEncryptedEnvelope,
  isValidSyncPassphrase,
  measureProgressPlaintextBytes,
  normalizeSyncPassphrase,
} from '../lib/crypto'
import { gunzipWithLimit } from '../lib/gunzip'
import { createEmptyProgress } from '../lib/merge'
import type { SyncableProgress } from '../types'

afterEach(() => {
  vi.unstubAllGlobals()
})

async function createExactPassphraseEnvelope(
  progress: SyncableProgress,
  passphrase: string,
  version: 1 | 2,
): Promise<EncryptedProgressEnvelope> {
  const salt = new Uint8Array(16)
  const iv = new Uint8Array(12)
  globalThis.crypto.getRandomValues(salt)
  globalThis.crypto.getRandomValues(iv)
  const bytes = new TextEncoder()
  const material = await crypto.subtle.importKey('raw', bytes.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: 10_000, salt },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  )
  const compression = version === 2 ? 'none' : undefined
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: bytes.encode(
        version === 1 ? `${ENCRYPTED_PROGRESS_FORMAT}:v1` : `${ENCRYPTED_PROGRESS_FORMAT}:v2:${compression}`,
      ),
    },
    key,
    bytes.encode(JSON.stringify(progress)),
  )
  return {
    format: ENCRYPTED_PROGRESS_FORMAT,
    version,
    ...(compression ? { compression } : {}),
    kdf: 'PBKDF2-SHA256',
    iterations: 10_000,
    cipher: 'AES-256-GCM',
    salt: btoa(String.fromCharCode(...salt)),
    iv: btoa(String.fromCharCode(...iv)),
    ciphertext: Buffer.from(ciphertext).toString('base64'),
    updatedAt: progress.updatedAt || 1000,
  }
}

describe('client-side progress encryption', () => {
  it('opens a v1 backup derived from the exact unnormalized passphrase', async () => {
    const progress = createEmptyProgress()
    const passphrase = '  Cafe\u0301-Sync  '
    const envelope = await encryptProgress(progress, 'ModernLegacySync#2026!', 10_000)
    expect(envelope.version).toBe(1)
    const bytes = new TextEncoder()
    const salt = Uint8Array.from(atob(envelope.salt), (character) => character.charCodeAt(0))
    const iv = Uint8Array.from(atob(envelope.iv), (character) => character.charCodeAt(0))
    const material = await crypto.subtle.importKey('raw', bytes.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', iterations: envelope.iterations, salt },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    )
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: bytes.encode(ENCRYPTED_PROGRESS_FORMAT + ':v1') },
      key,
      bytes.encode(JSON.stringify(progress)),
    )
    const legacy = { ...envelope, ciphertext: Buffer.from(ciphertext).toString('base64') }
    await expect(decryptProgress(legacy, passphrase)).resolves.toEqual(progress)
    await expect(decryptProgress(legacy, normalizeSyncPassphrase(passphrase))).rejects.toThrow(/口令错误/)
  })

  it('decrypts a v1 envelope with a raw passphrase whose trimmed length is below eight', async () => {
    const progress = createEmptyProgress()
    const paddedPassphrase = ' abcdef '
    const exactLegacy = await createExactPassphraseEnvelope(progress, paddedPassphrase, 1)
    const trimmedLegacy = await createExactPassphraseEnvelope(progress, 'abcdef', 1)

    await expect(decryptProgress(exactLegacy, paddedPassphrase)).resolves.toEqual(progress)
    await expect(decryptProgress(trimmedLegacy, paddedPassphrase)).resolves.toEqual(progress)
  })

  it('keeps rejecting whitespace-only passphrases and never applies the v1 raw-length bypass to v2', async () => {
    const progress = createEmptyProgress()
    const legacy = await createExactPassphraseEnvelope(progress, ' abcdef ', 1)
    const v2 = await createExactPassphraseEnvelope(progress, ' abcdef ', 2)

    await expect(decryptProgress(legacy, '        ')).rejects.toMatchObject({ code: 'PASSPHRASE_INVALID' })
    await expect(decryptProgress(v2, ' abcdef ')).rejects.toMatchObject({ code: 'PASSPHRASE_INVALID' })
    await expect(decryptProgress(v2, '        ')).rejects.toMatchObject({ code: 'PASSPHRASE_INVALID' })
  })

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
    await expect(encryptProgress(progress, 'short')).rejects.toThrow(new RegExp(String(MIN_SYNC_PASSPHRASE_LENGTH)))
    await expect(encryptProgress(progress, '        ')).rejects.toThrow(/空白|至少/)
    await expect(encryptProgress(progress, 'a       ')).rejects.toThrow(/空白|至少/)
    expect(DEFAULT_PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(210_000)
  })

  it('assesses passphrase strength against the 12-character minimum and flags weak passphrases', () => {
    expect(assessSyncPassphraseStrength('short').label).toBe('太短')
    expect(assessSyncPassphraseStrength('abcdefgh').score).toBe(0)
    expect(assessSyncPassphraseStrength('Password#2026').score).toBeLessThanOrEqual(2)
    const strong = assessSyncPassphraseStrength('Fire!Safe#2026-Engineer')
    expect(strong.score).toBe(4)
    expect(strong.label).toBe('强')
    expect(strong.hints.join(' ')).toMatch(/妥善保管/)
  })

  it('enforces the 12-character policy, rejects weak/invisible passphrases, and still decrypts legacy ciphertexts', async () => {
    expect(MIN_SYNC_PASSPHRASE_LENGTH).toBe(12)
    for (const weak of [
      'short',
      'abcdefgh',
      'abcdefghijkl',
      'aaaaaaaaaaaa',
      '123456789012',
      'password1234',
      'Password#2026',
      'P@ssw0rd#2026',
      'qwerty123456',
      'abc123456789',
      'learnloop2026',
      'ValidPass\u200b#2026',
      'Fire!Safe#2026\u200b',
      '            ',
      'a b c d e f',
    ]) {
      expect(isValidSyncPassphrase(weak), `${JSON.stringify(weak)} should be rejected`).toBe(false)
    }
    expect(isValidSyncPassphrase('Fire!Safe#2026-Engineer')).toBe(true)
    expect(isValidSyncPassphrase('correct horse battery staple')).toBe(true)
    expect(isValidSyncPassphrase('ValidPassphrase123!')).toBe(true)

    const progress = createEmptyProgress()
    await expect(encryptProgress(progress, 'password1234', 10_000)).rejects.toThrow(/弱口令|简单/)
    await expect(encryptProgress(progress, 'ValidPass\u200b#2026', 10_000)).rejects.toThrow(/不可见|零宽/)

    // Legacy ciphertexts encrypted under the old 8-character policy remain decryptable
    // so users can still rotate them to a compliant passphrase.
    const legacyPassphrase = 'Legacy#8'
    const salt = new Uint8Array(16)
    const iv = new Uint8Array(12)
    globalThis.crypto.getRandomValues(salt)
    globalThis.crypto.getRandomValues(iv)
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(legacyPassphrase), 'PBKDF2', false, [
      'deriveKey',
    ])
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', iterations: 10_000, salt },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    )
    const ciphertext = await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: new TextEncoder().encode(ENCRYPTED_PROGRESS_FORMAT + ':v1'),
      },
      key,
      new TextEncoder().encode(JSON.stringify(progress)),
    )
    const legacyEnvelope = {
      format: 'learnloop-encrypted-progress' as const,
      version: 1 as const,
      kdf: 'PBKDF2-SHA256' as const,
      iterations: 10_000,
      cipher: 'AES-256-GCM' as const,
      salt: btoa(String.fromCharCode(...salt)),
      iv: btoa(String.fromCharCode(...iv)),
      ciphertext: Buffer.from(ciphertext).toString('base64'),
      updatedAt: 1000,
    }
    await expect(decryptProgress(legacyEnvelope, legacyPassphrase)).resolves.toEqual(progress)
    await expect(encryptProgress(progress, legacyPassphrase, 10_000)).rejects.toThrow(/至少需要 12/)
  })

  it('rejects envelopes with invalid decoded salt or iv byte lengths', async () => {
    const progress = createEmptyProgress()
    const envelope = await encryptProgress(progress, 'CorrectPass123', 10_000)
    await expect(decryptProgress({ ...envelope, iv: btoa('short') }, 'CorrectPass123')).rejects.toThrow(/长度异常|损坏/)
    await expect(decryptProgress({ ...envelope, salt: btoa('short') }, 'CorrectPass123')).rejects.toThrow(
      /长度异常|损坏/,
    )
  })

  it('trims leading/trailing whitespace consistently across encryptProgress and decryptProgress', async () => {
    const progress = createEmptyProgress()
    progress.questionNotes['903662'] = {
      canonicalId: 903662,
      text: '修剪首尾空白回归测试',
      updatedAt: 100,
    }

    expect(normalizeSyncPassphrase('  StrongPass#2026!  ')).toBe('StrongPass#2026!')
    const envelope = await encryptProgress(progress, 'StrongPass#2026! ', 10_000)
    const decryptedTrimmed = await decryptProgress(envelope, 'StrongPass#2026!')
    const decryptedPadded = await decryptProgress(envelope, '  StrongPass#2026!\t')

    expect(decryptedTrimmed).toEqual(progress)
    expect(decryptedPadded).toEqual(progress)

    const envelopeFromPadded = await encryptProgress(progress, '  StrongPass#2026!  ', 10_000)
    await expect(decryptProgress(envelopeFromPadded, 'StrongPass#2026!')).resolves.toEqual(progress)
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
    await expect(decryptProgress({ ...v2Gzip, compression: 'none' }, 'MySecretPass#2026')).rejects.toThrow(
      /口令错误|损坏/,
    )

    // Invalid version/compression combination rejected by isEncryptedEnvelope
    expect(isEncryptedEnvelope({ ...v1Plain, compression: 'gzip' })).toBe(false)
    expect(isEncryptedEnvelope({ ...v2Gzip, compression: undefined })).toBe(false)
  })

  it('enforces tightened MAX_ITERATIONS (2_000_000) and rejects oversized uncompressed v1/v2 ciphertext payloads (P2-4)', async () => {
    expect(MAX_ITERATIONS).toBe(2_000_000)
    const progress = createEmptyProgress()
    await expect(encryptProgress(progress, 'MySecretPass#2026', 2_000_001)).rejects.toThrow(/迭代次数/)

    const validEnv = await encryptProgress(progress, 'MySecretPass#2026', 10_000, {
      compression: 'none',
    })
    await expect(decryptProgress({ ...validEnv, iterations: 2_000_001 }, 'MySecretPass#2026')).rejects.toThrow(
      /安全范围/,
    )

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

  it('decrypts v2 gzip envelopes without DecompressionStream using pure-JS fallback (Safari 15.4-16.3) and validates RFC 1952/1951 edge cases', async () => {
    const progress = createEmptyProgress()
    progress.updatedAt = 1700001234000
    for (let i = 1; i <= 10; i++) {
      progress.questionNotes[String(903660 + i)] = {
        canonicalId: 903660 + i,
        text: `第 ${i} 条消防安全技术实务：甲乙丙类厂房防火间距、泄压面积与耐火等级对比分析。`,
        updatedAt: 1700001234000,
      }
    }

    const v2Gzip = await encryptProgress(progress, 'SafariCompat#2026', 10_000, {
      compression: 'gzip',
    })
    expect(v2Gzip.version).toBe(2)
    expect(v2Gzip.compression).toBe('gzip')

    // Simulate Safari 15.4–16.3 where DecompressionStream is unavailable
    vi.stubGlobal('DecompressionStream', undefined)
    const decrypted = await decryptProgress(v2Gzip, 'SafariCompat#2026')
    expect(decrypted).toEqual(progress)

    // Cross-check gunzipWithLimit against node:zlib.gzipSync across levels 0, 1, 6, 9
    const payloads = [
      Buffer.alloc(0),
      Buffer.from('hello learnloop!'.repeat(200), 'utf8'),
      Buffer.from(JSON.stringify(progress), 'utf8'),
      Buffer.from('ABCD'.repeat(500) + 'XYZ123'.repeat(300) + '中文消防规范条文'.repeat(120), 'utf8'),
    ]
    for (const payload of payloads) {
      for (const level of [0, 1, 6, 9]) {
        const gz = zlib.gzipSync(payload, { level })
        const inflated = gunzipWithLimit(gz, 1024 * 1024)
        expect(Buffer.from(inflated).equals(payload)).toBe(true)
      }
    }

    // Concatenated gzip members
    const partA = zlib.gzipSync(Buffer.from('partA-', 'utf8'))
    const partB = zlib.gzipSync(Buffer.from('partB', 'utf8'))
    const concatGz = Buffer.concat([partA, partB])
    expect(Buffer.from(gunzipWithLimit(concatGz, 1024)).toString('utf8')).toBe('partA-partB')

    // Optional RFC 1952 header flags: FEXTRA + FNAME + FCOMMENT + FHCRC
    const rawDeflate = zlib.deflateRawSync(Buffer.from('header-flags-ok', 'utf8'))
    const crc = zlib.crc32(Buffer.from('header-flags-ok', 'utf8'))
    const headerParts: Buffer[] = [
      Buffer.from([0x1f, 0x8b, 0x08, 0x1e, 0, 0, 0, 0, 0, 255]), // FLG = FTEXT(0)|FHCRC(2)|FEXTRA(4)|FNAME(8)|FCOMMENT(16) = 0x1e
      Buffer.from([3, 0, 0x41, 0x42, 0x43]), // FEXTRA XLEN=3
      Buffer.from('progress.json\0', 'ascii'), // FNAME
      Buffer.from('comment\0', 'ascii'), // FCOMMENT
    ]
    const headerPrefix = Buffer.concat(headerParts)
    const headerCrc16 = zlib.crc32(headerPrefix) & 0xffff
    const fhcrcBuf = Buffer.from([headerCrc16 & 0xff, (headerCrc16 >>> 8) & 0xff])
    const trailer = Buffer.alloc(8)
    trailer.writeUInt32LE(crc >>> 0, 0)
    trailer.writeUInt32LE(Buffer.from('header-flags-ok', 'utf8').length >>> 0, 4)
    const fullWithFlags = Buffer.concat([headerPrefix, fhcrcBuf, rawDeflate, trailer])
    expect(Buffer.from(gunzipWithLimit(fullWithFlags, 1024)).toString('utf8')).toBe('header-flags-ok')

    // Corrupted CRC32 rejected
    const badCrcGz = Buffer.from(zlib.gzipSync(Buffer.from('integrity-check', 'utf8')))
    badCrcGz[badCrcGz.length - 5] ^= 0xff
    expect(() => gunzipWithLimit(badCrcGz, 1024)).toThrow(/损坏/)

    // Truncated stream rejected
    const validGz = zlib.gzipSync(Buffer.from('truncate-check', 'utf8'))
    expect(() => gunzipWithLimit(validGz.subarray(0, validGz.length - 3), 1024)).toThrow(/损坏/)

    // Size limit exceeded rejected
    const bigGz = zlib.gzipSync(Buffer.from('x'.repeat(2048), 'utf8'))
    expect(() => gunzipWithLimit(bigGz, 512)).toThrow(/安全限制/)
  })

  it('accepts RFC 1951 single-symbol dynamic Huffman trees with a one-bit code', () => {
    const bits: number[] = []
    const writeBits = (value: number, count: number) => {
      for (let i = 0; i < count; i += 1) bits.push((value >>> i) & 1)
    }
    const writeCode = (code: number, length: number) => {
      for (let i = length - 1; i >= 0; i -= 1) bits.push((code >>> i) & 1)
    }
    writeBits(1, 1) // BFINAL
    writeBits(2, 2) // BTYPE = dynamic Huffman
    writeBits(0, 5) // HLIT = 257 lit/len symbols
    writeBits(0, 5) // HDIST = 1 distance symbol
    writeBits(14, 4) // HCLEN = 18 code-length entries
    // CL order: [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15]
    // lengths: symbol 18 -> 1 bit, symbols 0 and 1 -> 2 bits, rest unused
    for (const len of [0, 0, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2]) writeBits(len, 3)
    writeCode(0, 1) // code-length symbol 18
    writeBits(127, 7) // repeat 138 zeros
    writeCode(0, 1) // symbol 18
    writeBits(107, 7) // repeat 118 zeros -> 256 unused literal lengths
    writeCode(3, 2) // lit/len symbol 256 (EOB) has code length 1
    writeCode(2, 2) // distance symbol 0 has code length 0 (empty distance tree)
    writeCode(0, 1) // single code bit 0 decodes as EOB
    while (bits.length % 8 !== 0) bits.push(0)
    const deflate = Buffer.alloc(bits.length / 8)
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0
      for (let b = 0; b < 8; b += 1) byte |= bits[i + b] << b
      deflate[i / 8] = byte
    }
    const header = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0, 0, 0, 0, 0, 0x03])
    const trailer = Buffer.alloc(8) // CRC32(empty) = 0, ISIZE = 0
    const gzip = Buffer.concat([header, deflate, trailer])
    expect(zlib.gunzipSync(gzip).length).toBe(0)
    expect(gunzipWithLimit(new Uint8Array(gzip), 1024).length).toBe(0)
  })

  it('rejects oversized plaintext payloads before encryption with actionable archive guidance and formats byte sizes', async () => {
    expect(formatByteSize(512)).toBe('512 B')
    expect(formatByteSize(2048)).toBe('2.0 KB')
    expect(formatByteSize(3 * 1024 * 1024)).toBe('3.00 MB')

    const oversized = createEmptyProgress()
    oversized.questionNotes['1'] = {
      canonicalId: 1,
      text: 'a'.repeat(MAX_ENCRYPT_PLAINTEXT_BYTES + 1024),
      updatedAt: 1000,
    }
    expect(measureProgressPlaintextBytes(oversized)).toBeGreaterThan(MAX_ENCRYPT_PLAINTEXT_BYTES)
    await expect(encryptProgress(oversized, 'MySecretPass#2026', 10_000)).rejects.toThrow(/安全上限.*归档/)
  })

  it('surfaces dropped malformed records via decryptProgressWithReport while preserving decryptProgress return shape', async () => {
    const rawWithInvalid = {
      ...createEmptyProgress(),
      schemaVersion: 2,
      updatedAt: 5000,
      activeRuns: {
        bad_active: { id: 'mismatch-id', subjectCode: 'fire_technical' },
      },
      settledRuns: {
        bad_settled: { id: 'bad_settled', subjectCode: 'fire_technical', items: [] },
      },
      questionNotes: {
        '10': { canonicalId: 10, text: '有效笔记', updatedAt: 4000 },
        bad_note: { canonicalId: 'NaN', text: 123 },
      },
    } as unknown as SyncableProgress

    const envelope = await encryptProgress(rawWithInvalid, 'MySecretPass#2026', 10_000)
    const report = await decryptProgressWithReport(envelope, 'MySecretPass#2026')
    expect(report.droppedActiveRuns).toBe(1)
    expect(report.droppedSettledRuns).toBe(1)
    expect(report.droppedNotes).toBe(1)
    expect(report.progress.questionNotes['10']?.text).toBe('有效笔记')

    const progressOnly = await decryptProgress(envelope, 'MySecretPass#2026')
    expect(progressOnly).toEqual(report.progress)
  })

  it('rejects invalid gzip magic bytes immediately and aborts chunked DecompressionStream bombs (H1)', async () => {
    expect(() => gunzipWithLimit(new Uint8Array([0x00, 0x01, 0x02, 0x03]), 1024)).toThrow(/损坏|格式|gzip/)

    // Encrypt a valid v2 gzip envelope, then stub DecompressionStream to emit > MAX_DECOMPRESSED_BYTES
    const progress = createEmptyProgress()
    progress.updatedAt = 1000
    const envelope = await encryptProgress(progress, 'BombPass#2026', 10_000, { compression: 'gzip' })

    class FakeBombDecompressionStream {
      readable: ReadableStream<Uint8Array>
      writable: WritableStream<Uint8Array>
      constructor() {
        const chunk = new Uint8Array(1024 * 1024)
        let emitted = 0
        this.writable = new WritableStream({
          write() {},
          close() {},
        })
        this.readable = new ReadableStream({
          pull(controller) {
            if (emitted > MAX_DECOMPRESSED_BYTES + chunk.byteLength) {
              controller.close()
              return
            }
            emitted += chunk.byteLength
            controller.enqueue(chunk)
          },
        })
      }
    }
    vi.stubGlobal('DecompressionStream', FakeBombDecompressionStream)
    await expect(decryptProgress(envelope, 'BombPass#2026')).rejects.toThrow(/安全限制/)
  })
})
