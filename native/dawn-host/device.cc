#include "device.h"

#include <dawn/native/DawnNative.h>

#include <array>
#include <stdexcept>
#include <string_view>

namespace refral {
WGPUStringView Text(std::string_view value) {
  return {value.data(), value.size()};
}
const DawnProcTable& NativeProcs() { return dawn::native::GetProcs(); }

bool Device::Wait(WGPUFuture future, uint64_t timeout) const {
  auto wait = WGPU_FUTURE_WAIT_INFO_INIT;
  wait.future = future;
  return procs_.instanceWaitAny(instance(), 1, &wait, timeout) ==
             WGPUWaitStatus_Success &&
         wait.completed;
}
Device::Device() {
  // Dispatch directly through Dawn's immutable C procedure table. Do not
  // install a process-wide proc table or application singleton.
  auto id = WGPU_INSTANCE_DESCRIPTOR_INIT;
  WGPUInstanceFeatureName feature = WGPUInstanceFeatureName_TimedWaitAny;
  id.requiredFeatureCount = 1;
  id.requiredFeatures = &feature;
  instance_.reset(procs_.createInstance(&id));
  if (!instance_) throw std::runtime_error("Dawn instance unavailable");
  auto options = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
  options.backendType = WGPUBackendType_Metal;
  auto request = WGPU_REQUEST_ADAPTER_CALLBACK_INFO_INIT;
  request.mode = WGPUCallbackMode_WaitAnyOnly;
  request.userdata1 = &adapter_;
  request.callback = [](WGPURequestAdapterStatus status, WGPUAdapter adapter,
                        WGPUStringView, void* out, void*) {
    if (status == WGPURequestAdapterStatus_Success)
      static_cast<decltype(adapter_)*>(out)->reset(adapter);
  };
  if (!Wait(procs_.instanceRequestAdapter(instance(), &options, request)) ||
      !adapter_)
    throw std::runtime_error("Metal adapter unavailable");
  auto info = WGPU_ADAPTER_INFO_INIT;
  if (procs_.adapterGetInfo(adapter_.get(), &info) != WGPUStatus_Success)
    throw std::runtime_error("Dawn adapter information unavailable");
  const bool hardware = info.backendType == WGPUBackendType_Metal &&
                        (info.adapterType == WGPUAdapterType_IntegratedGPU ||
                         info.adapterType == WGPUAdapterType_DiscreteGPU);
  name_ = std::string(info.device.data, info.device.length) + " / " +
          std::string(info.description.data, info.description.length);
  procs_.adapterInfoFreeMembers(info);
  if (!hardware)
    throw std::runtime_error("Dawn requires a hardware Metal adapter");

  auto desc = WGPU_DEVICE_DESCRIPTOR_INIT;
  std::array<WGPUFeatureName, 2> features{};
  for (const auto feature : {WGPUFeatureName_Float32Filterable,
                             WGPUFeatureName_DepthClipControl}) {
    if (procs_.adapterHasFeature(adapter_.get(), feature))
      features[desc.requiredFeatureCount++] = feature;
  }
  desc.requiredFeatures = features.data();
  desc.deviceLostCallbackInfo.mode = WGPUCallbackMode_AllowProcessEvents;
  desc.deviceLostCallbackInfo.userdata1 = &diagnostics_;
  desc.deviceLostCallbackInfo.callback =
      [](WGPUDevice const*, WGPUDeviceLostReason reason, WGPUStringView msg,
         void* out, void*) {
        if (reason == WGPUDeviceLostReason_Destroyed ||
            reason == WGPUDeviceLostReason_CallbackCancelled)
          return;
        auto& d = *static_cast<Diagnostics*>(out);
        std::lock_guard guard(d.lock);
        d.lost = true;
        d.errors.emplace_back(msg.data, msg.length);
      };
  desc.uncapturedErrorCallbackInfo.userdata1 = &diagnostics_;
  desc.uncapturedErrorCallbackInfo.callback =
      [](WGPUDevice const*, WGPUErrorType, WGPUStringView msg, void* out,
         void*) {
        auto& d = *static_cast<Diagnostics*>(out);
        std::lock_guard guard(d.lock);
        d.errors.emplace_back(msg.data, msg.length);
      };
  auto ready = WGPU_REQUEST_DEVICE_CALLBACK_INFO_INIT;
  ready.mode = WGPUCallbackMode_WaitAnyOnly;
  ready.userdata1 = &device_;
  ready.callback = [](WGPURequestDeviceStatus status, WGPUDevice device,
                      WGPUStringView, void* out, void*) {
    if (status == WGPURequestDeviceStatus_Success)
      static_cast<decltype(device_)*>(out)->reset(device);
  };
  if (!Wait(procs_.adapterRequestDevice(adapter_.get(), &desc, ready)) ||
      !device_)
    throw std::runtime_error("Dawn device unavailable");
  float32_filterable_ =
      procs_.deviceHasFeature(device(), WGPUFeatureName_Float32Filterable);
  depth_clip_control_ =
      procs_.deviceHasFeature(device(), WGPUFeatureName_DepthClipControl);
  queue_.reset(procs_.deviceGetQueue(device()));
  if (procs_.deviceGetLimits(device(), &limits_) != WGPUStatus_Success)
    throw std::runtime_error("Dawn device limits unavailable");
}
Device::~Device() {
  if (device_) procs_.deviceDestroy(device());
  if (instance_) procs_.instanceProcessEvents(instance());
}
void Device::Finish() const {
  bool ok = false;
  auto cb = WGPU_QUEUE_WORK_DONE_CALLBACK_INFO_INIT;
  cb.mode = WGPUCallbackMode_WaitAnyOnly;
  cb.userdata1 = &ok;
  cb.callback = [](WGPUQueueWorkDoneStatus status, WGPUStringView, void* out,
                   void*) {
    *static_cast<bool*>(out) = status == WGPUQueueWorkDoneStatus_Success;
  };
  if (!Wait(procs_.queueOnSubmittedWorkDone(queue(), cb)) || !ok)
    throw std::runtime_error("Dawn queue completion failed");
}
void Device::Poll() const { procs_.instanceProcessEvents(instance()); }
MemoryStats Device::Memory() const {
  class Dump final : public dawn::native::MemoryDump {
   public:
    MemoryStats stats;
    void AddScalar(const char* name, const char* key, const char*,
                   uint64_t value) override {
      if (std::string_view(key) != kNameSize) return;
      const std::string_view label(name);
      if (label.find("/buffer_") != std::string_view::npos) {
        ++stats.buffers;
        stats.buffer_bytes += value;
      } else if (label.find("/texture_") != std::string_view::npos) {
        ++stats.textures;
        stats.texture_bytes += value;
      }
    }
    void AddString(const char*, const char*, const std::string&) override {}
  } dump;
  dawn::native::DumpMemoryStatistics(device(), &dump);
  return dump.stats;
}
std::vector<std::string> Device::Errors() const {
  std::lock_guard guard(diagnostics_.lock);
  return diagnostics_.errors;
}
bool Device::Lost() const {
  std::lock_guard guard(diagnostics_.lock);
  return diagnostics_.lost;
}
}  // namespace refral
