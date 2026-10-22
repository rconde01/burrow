/** Conversions between Web Audio float samples and 16-bit PCM, which halves saved audio. */

export function floatToPcm16(chunks: Float32Array[]): Int16Array {
  const out = new Int16Array(chunks.reduce((n, c) => n + c.length, 0))
  let i = 0
  for (const chunk of chunks) {
    for (const sample of chunk) {
      const clamped = Math.max(-1, Math.min(1, sample))
      out[i++] = Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff)
    }
  }
  return out
}

export function pcm16ToFloat(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length)
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] < 0 ? pcm[i] / 0x8000 : pcm[i] / 0x7fff
  return out
}
