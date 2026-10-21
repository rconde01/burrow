/**
 * Requests the high-performance WebGPU adapter, so multi-GPU machines use the discrete GPU.
 * Works in windows and workers.
 */
export async function requestHighPerformanceDevice(
  requiredFeatures: GPUFeatureName[] = [],
): Promise<{ device: GPUDevice; adapter: GPUAdapter } | { error: string }> {
  if (!('gpu' in navigator) || !navigator.gpu) return { error: 'WebGPU is not available' }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) return { error: 'No WebGPU adapter found' }
  const missing = requiredFeatures.filter((f) => !adapter.features.has(f))
  if (missing.length) return { error: `GPU lacks ${missing.join(', ')}` }
  // Ask for the adapter's maximum limits; large models need big storage buffers.
  const device = await adapter.requestDevice({
    // Enable fp16 whenever the GPU has it; fp16 models need it and others run faster with it.
    requiredFeatures: [
      ...new Set([
        ...requiredFeatures,
        ...(adapter.features.has('shader-f16') ? ['shader-f16' as const] : []),
      ]),
    ],
    requiredLimits: {
      maxBufferSize: adapter.limits.maxBufferSize,
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxComputeWorkgroupStorageSize: adapter.limits.maxComputeWorkgroupStorageSize,
    },
  })
  return { device, adapter }
}

export function describeAdapter(adapter: GPUAdapter): string {
  const { vendor, architecture, description } = adapter.info
  return description || [vendor, architecture].filter(Boolean).join(' / ') || 'Unknown GPU'
}
