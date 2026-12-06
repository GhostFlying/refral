#ifndef REFRAL_DAWN_HOST_DEVICE_H_
#define REFRAL_DAWN_HOST_DEVICE_H_

#include <dawn/dawn_proc.h>
#include <dawn/webgpu.h>

#include <mutex>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace refral {
const DawnProcTable& NativeProcs();

template <class T, auto Release>
class Handle {
 public:
  Handle() = default;
  explicit Handle(T value) : value_(value) {}
  ~Handle() { reset(); }
  Handle(Handle&& other) noexcept : value_(std::exchange(other.value_, {})) {}
  Handle& operator=(Handle&& other) noexcept {
    if (this != &other) reset(std::exchange(other.value_, {}));
    return *this;
  }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  void reset(T value = {}) {
    if (value_) (NativeProcs().*Release)(value_);
    value_ = value;
  }
  T get() const { return value_; }
  explicit operator bool() const { return value_ != nullptr; }

 private:
  T value_{};
};

using Buffer = Handle<WGPUBuffer, &DawnProcTable::bufferRelease>;
using Group = Handle<WGPUBindGroup, &DawnProcTable::bindGroupRelease>;
using GroupLayout =
    Handle<WGPUBindGroupLayout, &DawnProcTable::bindGroupLayoutRelease>;
using Pipeline =
    Handle<WGPURenderPipeline, &DawnProcTable::renderPipelineRelease>;
using PipelineLayout =
    Handle<WGPUPipelineLayout, &DawnProcTable::pipelineLayoutRelease>;
using Shader = Handle<WGPUShaderModule, &DawnProcTable::shaderModuleRelease>;
using Texture = Handle<WGPUTexture, &DawnProcTable::textureRelease>;
using View = Handle<WGPUTextureView, &DawnProcTable::textureViewRelease>;
using Sampler = Handle<WGPUSampler, &DawnProcTable::samplerRelease>;
using Encoder =
    Handle<WGPUCommandEncoder, &DawnProcTable::commandEncoderRelease>;
using Pass =
    Handle<WGPURenderPassEncoder, &DawnProcTable::renderPassEncoderRelease>;
using Commands =
    Handle<WGPUCommandBuffer, &DawnProcTable::commandBufferRelease>;

WGPUStringView Text(std::string_view value);

struct MemoryStats {
  uint64_t buffers = 0, buffer_bytes = 0, textures = 0, texture_bytes = 0;
};

class Device {
 public:
  Device();
  ~Device();
  Device(const Device&) = delete;
  Device& operator=(const Device&) = delete;
  bool Wait(WGPUFuture future, uint64_t timeout = UINT64_MAX) const;
  void Finish() const;
  std::vector<std::string> Errors() const;
  bool Lost() const;
  void Poll() const;
  MemoryStats Memory() const;
  const DawnProcTable& procs() const { return procs_; }

  WGPUInstance instance() const { return instance_.get(); }
  WGPUDevice device() const { return device_.get(); }
  WGPUQueue queue() const { return queue_.get(); }
  const WGPULimits& limits() const { return limits_; }
  const std::string& name() const { return name_; }
  bool float32_filterable() const { return float32_filterable_; }
  bool depth_clip_control() const { return depth_clip_control_; }

 private:
  const DawnProcTable& procs_ = NativeProcs();
  struct Diagnostics {
    mutable std::mutex lock;
    std::vector<std::string> errors;
    bool lost = false;
  } diagnostics_;
  Handle<WGPUInstance, &DawnProcTable::instanceRelease> instance_;
  Handle<WGPUAdapter, &DawnProcTable::adapterRelease> adapter_;
  Handle<WGPUDevice, &DawnProcTable::deviceRelease> device_;
  Handle<WGPUQueue, &DawnProcTable::queueRelease> queue_;
  WGPULimits limits_ = WGPU_LIMITS_INIT;
  std::string name_;
  bool float32_filterable_ = false;
  bool depth_clip_control_ = false;
};
}  // namespace refral
#endif
