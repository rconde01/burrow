import type { LlmChunk } from '../../../shared/types'

export interface LlmStream {
  requestId: string
  cancel(): void
}

/**
 * Starts an LLM request and streams its chunks to onChunk. Subscribes before the request is sent
 * and buffers chunks until the request id is known, so no early tokens are lost.
 */
export async function streamLlm(
  start: () => Promise<string>,
  onChunk: (chunk: LlmChunk) => void,
): Promise<LlmStream> {
  let requestId: string | undefined
  const early: LlmChunk[] = []
  const unsubscribe = window.burrow.llm.onChunk((chunk) => {
    if (requestId === undefined) early.push(chunk)
    else if (chunk.requestId === requestId) deliver(chunk)
  })
  const deliver = (chunk: LlmChunk): void => {
    onChunk(chunk)
    if (chunk.done) unsubscribe()
  }
  try {
    requestId = await start()
  } catch (err) {
    unsubscribe()
    throw err
  }
  for (const chunk of early) if (chunk.requestId === requestId) deliver(chunk)
  const id = requestId
  return { requestId: id, cancel: () => void window.burrow.llm.cancel(id) }
}
