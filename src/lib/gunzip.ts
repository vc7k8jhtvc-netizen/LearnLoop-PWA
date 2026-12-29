const CORRUPT_GZIP_ERR = '远端压缩数据损坏，无法解压'
const SIZE_LIMIT_ERR = '远端同步数据解压后体积超出安全限制'

const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15] as const

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
] as const

const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0] as const

const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
  8193, 12289, 16385, 24577,
] as const

const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
] as const

const MAX_BITS = 15

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function updateCrc32(crc: number, bytes: Uint8Array, start: number, end: number): number {
  let c = crc ^ 0xffffffff
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

interface HuffmanTree {
  counts: Int32Array
  symbols: Int32Array
}

function buildHuffmanTree(
  lengths: Int32Array,
  numSyms: number,
  allowEmpty = false,
  allowIncompleteCodes = false,
): HuffmanTree {
  const counts = new Int32Array(MAX_BITS + 1)
  let nonZero = 0
  for (let i = 0; i < numSyms; i++) {
    const len = lengths[i]
    if (len < 0 || len > MAX_BITS) {
      throw new Error(CORRUPT_GZIP_ERR)
    }
    if (len > 0) {
      counts[len] += 1
      nonZero += 1
    }
  }
  if (nonZero === 0) {
    if (allowEmpty) {
      return { counts, symbols: new Int32Array(0) }
    }
    throw new Error(CORRUPT_GZIP_ERR)
  }

  let left = 1
  for (let len = 1; len <= MAX_BITS; len++) {
    left <<= 1
    left -= counts[len]
    if (left < 0) {
      throw new Error(CORRUPT_GZIP_ERR)
    }
  }
  // Over-subscribed trees are rejected above. Incomplete trees are malformed too,
  // except the single one-bit code allowed by RFC 1951 and the code-length tree
  // (CODES), whose unused leaves are permitted by zlib/puff decoders.
  // RFC 1951 allows a single one-bit symbol (incomplete tree whose only code is
  // length 1), so the leftover-leaf check must key off the longest code length.
  if (left > 0 && !allowIncompleteCodes && !(nonZero === 1 && counts[1] === 1)) {
    throw new Error(CORRUPT_GZIP_ERR)
  }

  const offsets = new Int32Array(MAX_BITS + 1)
  for (let len = 1; len < MAX_BITS; len++) {
    offsets[len + 1] = offsets[len] + counts[len]
  }

  const symbols = new Int32Array(nonZero)
  for (let sym = 0; sym < numSyms; sym++) {
    const len = lengths[sym]
    if (len !== 0) {
      symbols[offsets[len]] = sym
      offsets[len] += 1
    }
  }

  return { counts, symbols }
}

const FIXED_LIT_TREE = (() => {
  const lengths = new Int32Array(288)
  for (let i = 0; i <= 143; i++) lengths[i] = 8
  for (let i = 144; i <= 255; i++) lengths[i] = 9
  for (let i = 256; i <= 279; i++) lengths[i] = 7
  for (let i = 280; i <= 287; i++) lengths[i] = 8
  return buildHuffmanTree(lengths, 288)
})()

const FIXED_DIST_TREE = (() => {
  const lengths = new Int32Array(32)
  lengths.fill(5)
  return buildHuffmanTree(lengths, 32)
})()

class BitReader {
  private readonly data: Uint8Array
  bytePos: number
  private bitBuf = 0
  private bitCount = 0

  constructor(data: Uint8Array, startOffset = 0) {
    this.data = data
    this.bytePos = startOffset
  }

  readByte(): number {
    if (this.bytePos >= this.data.length) {
      throw new Error(CORRUPT_GZIP_ERR)
    }
    return this.data[this.bytePos++]
  }

  readUint16LE(): number {
    const b0 = this.readByte()
    const b1 = this.readByte()
    return b0 | (b1 << 8)
  }

  readUint32LE(): number {
    const b0 = this.readByte()
    const b1 = this.readByte()
    const b2 = this.readByte()
    const b3 = this.readByte()
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0
  }

  alignToByte(): void {
    this.bitBuf = 0
    this.bitCount = 0
  }

  readAlignedBytes(len: number): { src: Uint8Array; start: number } {
    if (len < 0 || this.bytePos + len > this.data.length) {
      throw new Error(CORRUPT_GZIP_ERR)
    }
    const start = this.bytePos
    this.bytePos += len
    return { src: this.data, start }
  }

  readBits(n: number): number {
    if (n === 0) return 0
    while (this.bitCount < n) {
      if (this.bytePos >= this.data.length) {
        throw new Error(CORRUPT_GZIP_ERR)
      }
      this.bitBuf |= this.data[this.bytePos++] << this.bitCount
      this.bitCount += 8
    }
    const val = this.bitBuf & ((1 << n) - 1)
    this.bitBuf >>>= n
    this.bitCount -= n
    return val
  }

  decodeSymbol(tree: HuffmanTree): number {
    let code = 0
    let first = 0
    let index = 0
    for (let len = 1; len <= MAX_BITS; len++) {
      if (this.bitCount === 0) {
        if (this.bytePos >= this.data.length) {
          throw new Error(CORRUPT_GZIP_ERR)
        }
        this.bitBuf = this.data[this.bytePos++]
        this.bitCount = 8
      }
      code |= this.bitBuf & 1
      this.bitBuf >>>= 1
      this.bitCount -= 1

      const count = tree.counts[len]
      const offset = code - first
      if (offset >= 0 && offset < count) {
        const symbolIndex = index + offset
        if (symbolIndex < 0 || symbolIndex >= tree.symbols.length) {
          throw new Error(CORRUPT_GZIP_ERR)
        }
        return tree.symbols[symbolIndex]
      }
      index += count
      first += count
      first <<= 1
      code <<= 1
    }
    throw new Error(CORRUPT_GZIP_ERR)
  }
}

class OutputBuffer {
  private buf: Uint8Array
  length = 0
  private readonly maxBytes: number

  constructor(maxBytes: number, initialCapacity = 4096) {
    this.maxBytes = maxBytes
    const cap = Math.max(256, Math.min(initialCapacity, Math.max(256, maxBytes)))
    this.buf = new Uint8Array(cap)
  }

  private ensureCapacity(extra: number): void {
    const needed = this.length + extra
    if (needed > this.maxBytes) {
      throw new Error(SIZE_LIMIT_ERR)
    }
    if (needed <= this.buf.length) return
    let nextCap = this.buf.length * 2
    while (nextCap < needed) {
      nextCap *= 2
    }
    const next = new Uint8Array(Math.min(nextCap, this.maxBytes))
    next.set(this.buf.subarray(0, this.length))
    this.buf = next
  }

  pushByte(b: number): void {
    this.ensureCapacity(1)
    this.buf[this.length++] = b
  }

  appendSlice(src: Uint8Array, start: number, len: number): void {
    this.ensureCapacity(len)
    this.buf.set(src.subarray(start, start + len), this.length)
    this.length += len
  }

  copyMatch(memberStart: number, dist: number, len: number): void {
    if (dist <= 0 || this.length - memberStart < dist) {
      throw new Error(CORRUPT_GZIP_ERR)
    }
    this.ensureCapacity(len)
    let srcIdx = this.length - dist
    for (let i = 0; i < len; i++) {
      this.buf[this.length++] = this.buf[srcIdx++]
    }
  }

  slice(start: number, end: number): Uint8Array {
    return this.buf.subarray(start, end)
  }

  toArrayBufferUint8(): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(new ArrayBuffer(this.length))
    out.set(this.buf.subarray(0, this.length))
    return out
  }
}

function readDynamicTrees(reader: BitReader): { litTree: HuffmanTree; distTree: HuffmanTree } {
  const hlit = reader.readBits(5) + 257
  const hdist = reader.readBits(5) + 1
  const hclen = reader.readBits(4) + 4
  if (hlit > 286 || hdist > 30) {
    throw new Error(CORRUPT_GZIP_ERR)
  }

  const clLengths = new Int32Array(19)
  for (let i = 0; i < hclen; i++) {
    clLengths[CL_ORDER[i]] = reader.readBits(3)
  }
  const clTree = buildHuffmanTree(clLengths, 19, false, true)

  const total = hlit + hdist
  const lengths = new Int32Array(total)
  let idx = 0
  while (idx < total) {
    const sym = reader.decodeSymbol(clTree)
    if (sym < 16) {
      lengths[idx++] = sym
    } else {
      let repeat: number
      let value = 0
      if (sym === 16) {
        if (idx === 0) throw new Error(CORRUPT_GZIP_ERR)
        value = lengths[idx - 1]
        repeat = 3 + reader.readBits(2)
      } else if (sym === 17) {
        repeat = 3 + reader.readBits(3)
      } else {
        repeat = 11 + reader.readBits(7)
      }
      if (idx + repeat > total) {
        throw new Error(CORRUPT_GZIP_ERR)
      }
      for (let r = 0; r < repeat; r++) {
        lengths[idx++] = value
      }
    }
  }

  if (lengths[256] === 0) {
    throw new Error(CORRUPT_GZIP_ERR)
  }

  const litTree = buildHuffmanTree(lengths.subarray(0, hlit), hlit)
  const distTree = buildHuffmanTree(lengths.subarray(hlit, total), hdist, true)
  return { litTree, distTree }
}

function inflateMember(reader: BitReader, out: OutputBuffer, memberStart: number): void {
  let bfinal: number
  do {
    bfinal = reader.readBits(1)
    const btype = reader.readBits(2)
    if (btype === 0) {
      reader.alignToByte()
      const len = reader.readUint16LE()
      const nlen = reader.readUint16LE()
      if ((len ^ nlen) !== 0xffff) {
        throw new Error(CORRUPT_GZIP_ERR)
      }
      if (len > 0) {
        const { src, start } = reader.readAlignedBytes(len)
        out.appendSlice(src, start, len)
      }
    } else if (btype === 1 || btype === 2) {
      const { litTree, distTree } =
        btype === 1 ? { litTree: FIXED_LIT_TREE, distTree: FIXED_DIST_TREE } : readDynamicTrees(reader)

      while (true) {
        const sym = reader.decodeSymbol(litTree)
        if (sym < 256) {
          out.pushByte(sym)
        } else if (sym === 256) {
          break
        } else {
          const lenIdx = sym - 257
          if (lenIdx < 0 || lenIdx >= LEN_BASE.length) {
            throw new Error(CORRUPT_GZIP_ERR)
          }
          const matchLen = LEN_BASE[lenIdx] + reader.readBits(LEN_EXTRA[lenIdx])
          if (distTree.symbols.length === 0) {
            throw new Error(CORRUPT_GZIP_ERR)
          }
          const distSym = reader.decodeSymbol(distTree)
          if (distSym < 0 || distSym >= DIST_BASE.length) {
            throw new Error(CORRUPT_GZIP_ERR)
          }
          const matchDist = DIST_BASE[distSym] + reader.readBits(DIST_EXTRA[distSym])
          out.copyMatch(memberStart, matchDist, matchLen)
        }
      }
    } else {
      throw new Error(CORRUPT_GZIP_ERR)
    }
  } while (bfinal === 0)
}

/**
 * Pure-JS RFC 1952 (Gzip) + RFC 1951 (DEFLATE) decompressor with strict size
 * bounding and CRC-32/ISIZE verification for browsers lacking DecompressionStream
 * (e.g. Safari / iOS 15.4–16.3).
 */
export function gunzipWithLimit(input: Uint8Array, maxBytes: number): Uint8Array<ArrayBuffer> {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) {
    throw new Error(SIZE_LIMIT_ERR)
  }
  if (input.byteLength < 18) {
    throw new Error(CORRUPT_GZIP_ERR)
  }
  if (input[0] !== 0x1f || input[1] !== 0x8b || input[2] !== 8 || (input[3] & 0xe0) !== 0) {
    throw new Error(CORRUPT_GZIP_ERR)
  }

  const reader = new BitReader(input, 0)
  const initialCapacity = Math.min(maxBytes, 1024 * 1024, Math.max(input.byteLength * 3, 4096))
  const out = new OutputBuffer(maxBytes, initialCapacity)

  while (reader.bytePos < input.byteLength) {
    const headerStart = reader.bytePos
    const id1 = reader.readByte()
    const id2 = reader.readByte()
    const cm = reader.readByte()
    const flg = reader.readByte()
    if (id1 !== 0x1f || id2 !== 0x8b || cm !== 8 || (flg & 0xe0) !== 0) {
      throw new Error(CORRUPT_GZIP_ERR)
    }
    // Skip MTIME (4), XFL (1), OS (1)
    for (let i = 0; i < 6; i++) reader.readByte()

    if ((flg & 0x04) !== 0) {
      const xlen = reader.readUint16LE()
      for (let i = 0; i < xlen; i++) reader.readByte()
    }
    if ((flg & 0x08) !== 0) {
      while (reader.readByte() !== 0) {
        // Skip FNAME
      }
    }
    if ((flg & 0x10) !== 0) {
      while (reader.readByte() !== 0) {
        // Skip FCOMMENT
      }
    }
    if ((flg & 0x02) !== 0) {
      const headerEnd = reader.bytePos
      const expectedHeaderCrc = reader.readUint16LE()
      const actualHeaderCrc = updateCrc32(0, input, headerStart, headerEnd) & 0xffff
      if (actualHeaderCrc !== expectedHeaderCrc) {
        throw new Error(CORRUPT_GZIP_ERR)
      }
    }

    const memberStart = out.length
    inflateMember(reader, out, memberStart)
    reader.alignToByte()

    const expectedCrc = reader.readUint32LE()
    const expectedIsize = reader.readUint32LE()
    const memberBytes = out.slice(memberStart, out.length)
    const actualCrc = updateCrc32(0, memberBytes, 0, memberBytes.length)
    if (actualCrc !== expectedCrc || memberBytes.length >>> 0 !== expectedIsize) {
      throw new Error(CORRUPT_GZIP_ERR)
    }
  }

  return out.toArrayBufferUint8()
}
