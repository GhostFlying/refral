#include "host.h"

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstring>
#include <deque>
#include <list>
#include <map>
#include <optional>
#include <span>
#include <stdexcept>
#include <tuple>
#include <unordered_map>
#include <vector>

namespace refral {
namespace {
constexpr size_t kPageBytes = 256 * 1024;
constexpr size_t kGeometryBytes = 32 * 1024 * 1024;
constexpr size_t kGeometryEntries = 512;
constexpr uint32_t kRunRows = 6144;
constexpr uint32_t kRunCutoff = 16;
constexpr uint32_t kRunWindow = 1024;
constexpr size_t kMaxRunPages = 16;
constexpr size_t kMaxUniformPages = 64;
constexpr uint32_t kColor = 0x4000, kDepth = 0x100;

size_t Align(size_t size, size_t alignment) {
  return (size + alignment - 1) / alignment * alignment;
}
template <class T>
T Load(const uint8_t* pointer) {
  T value{};
  std::memcpy(&value, pointer, sizeof(value));
  return value;
}
bool Same(const void* a, const void* b, size_t n) {
  return n == 0 || std::memcmp(a, b, n) == 0;
}
WGPUCompareFunction Compare(uint32_t f) {
  switch (f) {
    case 0x200:
      return WGPUCompareFunction_Never;
    case 0x201:
      return WGPUCompareFunction_Less;
    case 0x202:
      return WGPUCompareFunction_Equal;
    case 0x203:
      return WGPUCompareFunction_LessEqual;
    case 0x204:
      return WGPUCompareFunction_Greater;
    case 0x205:
      return WGPUCompareFunction_NotEqual;
    case 0x206:
      return WGPUCompareFunction_GreaterEqual;
    default:
      return WGPUCompareFunction_Always;
  }
}
WGPUBlendOperation BlendOp(uint32_t op) {
  switch (op) {
    case 0x8007:
      return WGPUBlendOperation_Min;
    case 0x8008:
      return WGPUBlendOperation_Max;
    case 0x800a:
      return WGPUBlendOperation_Subtract;
    case 0x800b:
      return WGPUBlendOperation_ReverseSubtract;
    default:
      return WGPUBlendOperation_Add;
  }
}
WGPUBlendFactor BlendFactor(uint32_t factor, bool alpha) {
  switch (factor) {
    case 0:
      return WGPUBlendFactor_Zero;
    case 1:
      return WGPUBlendFactor_One;
    case 0x300:
      return alpha ? WGPUBlendFactor_SrcAlpha : WGPUBlendFactor_Src;
    case 0x301:
      return alpha ? WGPUBlendFactor_OneMinusSrcAlpha
                   : WGPUBlendFactor_OneMinusSrc;
    case 0x302:
      return WGPUBlendFactor_SrcAlpha;
    case 0x303:
      return WGPUBlendFactor_OneMinusSrcAlpha;
    case 0x304:
      return WGPUBlendFactor_DstAlpha;
    case 0x305:
      return WGPUBlendFactor_OneMinusDstAlpha;
    case 0x306:
      return alpha ? WGPUBlendFactor_DstAlpha : WGPUBlendFactor_Dst;
    case 0x307:
      return alpha ? WGPUBlendFactor_OneMinusDstAlpha
                   : WGPUBlendFactor_OneMinusDst;
    case 0x308:
      return alpha ? WGPUBlendFactor_One : WGPUBlendFactor_SrcAlphaSaturated;
    case 0x8001:
    case 0x8003:
      return WGPUBlendFactor_Constant;
    default:
      return WGPUBlendFactor_OneMinusConstant;
  }
}
uint32_t Lanes(uint32_t type) {
  if (type >= 0x8b50 && type <= 0x8b52) return type - 0x8b50 + 2;
  return 1;
}
WGPUVertexFormat Format(uint32_t lanes) {
  switch (lanes) {
    case 1:
      return WGPUVertexFormat_Float32;
    case 2:
      return WGPUVertexFormat_Float32x2;
    case 3:
      return WGPUVertexFormat_Float32x3;
    default:
      return WGPUVertexFormat_Float32x4;
  }
}
size_t ComponentBytes(uint32_t type) {
  if (type == 0x1406) return 4;
  if (type == 0x1402 || type == 0x1403) return 2;
  return 1;
}
float Component(const uint8_t* p, uint32_t type, bool normalized) {
  switch (type) {
    case 0x1400:
      return normalized ? std::max(-1.0f, Load<int8_t>(p) / 127.0f)
                        : Load<int8_t>(p);
    case 0x1401:
      return normalized ? *p / 255.0f : *p;
    case 0x1402:
      return normalized ? std::max(-1.0f, Load<int16_t>(p) / 32767.0f)
                        : Load<int16_t>(p);
    case 0x1403:
      return normalized ? Load<uint16_t>(p) / 65535.0f : Load<uint16_t>(p);
    default:
      return Load<float>(p);
  }
}

struct GeometryKey {
  std::array<uint32_t, 10> words{};
  std::array<uint64_t, 4> wide{};
  bool operator==(const GeometryKey&) const = default;
};
struct GeometryEntry {
  GeometryKey key;
  Buffer buffer;
  uint32_t vertices;
  size_t bytes;
};
struct BoundGeometry {
  std::array<WGPUBuffer, 16> buffers{};
  std::array<Buffer, 16> owned;
  Buffer owned_index;
  std::array<uint32_t, 16> slots{}, lanes{}, stride{};
  size_t count = 0;
  WGPUBuffer index = nullptr;
  uint32_t elements = 0;
  WGPUPrimitiveTopology topology = WGPUPrimitiveTopology_TriangleList;
};
struct Page {
  Buffer gpu;
  std::vector<uint8_t> staging;
  size_t next = 0;
  size_t end = 0;
};
struct Stream {
  std::vector<Page> pages;
  size_t index = 0;
  void Rewind() {
    index = 0;
    for (auto& p : pages) p.next = p.end = 0;
  }
};
struct Slot {
  size_t page = 0;
  uint32_t offset = 0;
  bool operator==(const Slot&) const = default;
};
struct BindKey {
  size_t v, f;
  auto operator<=>(const BindKey&) const = default;
};
struct Program {
  Executable meta;
  Shader vertex, fragment, run;
  GroupLayout ordinary_group, run_group;
  PipelineLayout ordinary_layout, run_layout;
  std::map<std::vector<uint32_t>, Pipeline> ordinary;
  struct Variant {
    Pipeline pipeline;
    WGPUFuture future{};
    bool done = false;
  };
  std::map<std::vector<uint32_t>, std::unique_ptr<Variant>> variants;
  std::map<BindKey, Group> ordinary_bindings, run_bindings;
};
struct DriverBinding {
  std::array<uint32_t, 4> key;
  Buffer buffer;
  Group group;
};
struct Fence {
  WGPUFuture future{};
  bool done = false, ok = false;
  size_t bytes = 0;
  std::vector<Buffer> buffers;
};
struct PreparedDraw {
  Program* program = nullptr;
  BoundGeometry geometry;
  RfRaster raster{};
  uint32_t first = 0, count = 0;
  WGPURenderPipeline pipeline = nullptr;
  WGPURenderPipeline variant = nullptr;
  WGPUBindGroup driver = nullptr;
  uint64_t f_version = 0;
  std::vector<uint8_t> fragment;
};
struct PendingRun {
  PreparedDraw draw;
  uint32_t stride = 0, rows = 0;
};

constexpr char kClearShader[] = R"(
struct Parameters { color: vec4f, depth: f32, pad0: f32, pad1: f32, pad2: f32 }
@group(0) @binding(0) var<uniform> params: Parameters;
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32((i << 1u) & 2u) * 2 - 1, f32(i & 2u) * 2 - 1, 0, 1);
}
@fragment fn color() -> @location(0) vec4f { return params.color; }
struct Output { @location(0) color: vec4f, @builtin(frag_depth) depth: f32 }
@fragment fn colorDepth() -> Output { return Output(params.color, params.depth); }
)";
}  // namespace

struct Host::State {
  Device& gpu;
  const RunPolicy policy;
  const bool audit;
  bool broken = false;
  Stats stats;
  std::string error;
  uint32_t width = 0, height = 0;
  bool opaque = false;
  Texture target, depth;
  View target_view, depth_view;
  Encoder encoder;
  Pass pass;
  GroupLayout empty_layout, driver_layout, clear_layout;
  Group empty_group;
  Shader clear_shader;
  PipelineLayout clear_pipeline_layout;
  std::map<uint32_t, Pipeline> clear_pipelines;
  std::map<size_t, Group> clear_groups;
  std::unordered_map<uint32_t, Program> programs;
  std::list<DriverBinding> drivers;
  std::list<GeometryEntry> geometry;
  size_t geometry_bytes = 0;
  // This hint stores only keys and must reacquire live entries on every hit.
  std::array<GeometryKey, 16> hint{};
  size_t hint_count = 0;
  Stream vertices, fragments, storage, clears;
  std::vector<Buffer> retiring;
  size_t retiring_bytes = 0, outstanding_bytes = 0;
  std::deque<std::unique_ptr<Fence>> fences;
  WGPURenderPipeline active_pipeline = nullptr;
  WGPUBindGroup active_uniform = nullptr, active_driver = nullptr;
  bool empty_bound = false;
  std::array<uint32_t, 2> offsets{};
  std::array<WGPUBuffer, 16> bound_vertices{};
  WGPUBuffer bound_index = nullptr;
  std::optional<RfRaster> dynamic_state;
  Program* last_v_program = nullptr;
  Program* last_f_program = nullptr;
  uint64_t last_f_version = 0;
  uint32_t last_v_len = 0;
  std::array<uint8_t, 32> last_v{};
  Slot last_v_slot{}, last_f_slot{};
  uint32_t frame_draws = 0, prior_draws = 0, short_runs = 0, backoff = 0;
  std::optional<PreparedDraw> ordinary_template;
  std::optional<PendingRun> pending;
  std::vector<uint8_t> slab;
  std::vector<std::unique_ptr<Program::Variant>> retired_variants;

#define RF_COUNT(key, n)         \
  do {                           \
    if (audit) stats.key += (n); \
  } while (false)

  State(Device& d, RunPolicy p, bool a) : gpu(d), policy(p), audit(a) {
    empty_layout = Layout({});
    empty_group = MakeGroup(empty_layout.get(), {});
    auto binding =
        LayoutEntry(0, WGPUShaderStage_Vertex | WGPUShaderStage_Fragment,
                    WGPUBufferBindingType_Uniform, false, 32);
    driver_layout = Layout({&binding, 1});
    if (p != RunPolicy::kOrdinary) slab.reserve(kPageBytes);
  }
  ~State() {
    // Callback userdata is retained until its future has been serviced.
    pending.reset();
    try {
      if (!broken && !gpu.Lost()) Flush();
      gpu.Finish();
    } catch (...) {
    }
    for (const auto& f : fences)
      if (!f->done) gpu.Wait(f->future);
    for (auto& [id, p] : programs) WaitVariants(p);
    for (auto& v : retired_variants)
      if (!v->done) gpu.Wait(v->future);
  }

  void WaitVariants(Program& p) {
    for (auto& [key, v] : p.variants)
      if (!v->done) gpu.Wait(v->future);
  }
  void Release(uint32_t id) {
    const auto it = programs.find(id);
    if (it == programs.end()) return;
    if (last_v_program == &it->second) last_v_program = nullptr;
    if (last_f_program == &it->second) last_f_program = nullptr;
    for (auto& [key, v] : it->second.variants)
      if (!v->done) retired_variants.push_back(std::move(v));
    programs.erase(it);
  }

  Buffer MakeBuffer(uint64_t bytes, WGPUBufferUsage usage) {
    auto desc = WGPU_BUFFER_DESCRIPTOR_INIT;
    desc.size = bytes;
    desc.usage = usage;
    Buffer b(gpu.procs().deviceCreateBuffer(gpu.device(), &desc));
    if (!b) throw std::runtime_error("Dawn buffer allocation returned null");
    RF_COUNT(buffers, 1);
    return b;
  }
  void Write(WGPUBuffer b, uint64_t offset, const void* data, size_t bytes) {
    if (!bytes) return;
    gpu.procs().queueWriteBuffer(gpu.queue(), b, offset, data, bytes);
    RF_COUNT(queue_writes, 1);
  }
  void Retire(Buffer buffer, size_t bytes) {
    retiring.push_back(std::move(buffer));
    retiring_bytes += bytes;
    if (audit) {
      stats.retired_bytes = outstanding_bytes + retiring_bytes;
      stats.peak_retired_bytes =
          std::max(stats.peak_retired_bytes, stats.retired_bytes);
    }
  }
  void Reap(bool wait = false) {
    size_t covered = 0;
    const bool lost = gpu.Lost();
    for (size_t i = 0; i < fences.size(); ++i) {
      auto& f = *fences[i];
      if (!f.done && !gpu.Wait(f.future, wait ? UINT64_MAX : 0)) break;
      if (f.ok || lost) covered = i + 1;
    }
    while (covered--) {
      outstanding_bytes -= fences.front()->bytes;
      fences.pop_front();
    }
    if (audit) stats.retired_bytes = outstanding_bytes + retiring_bytes;
    std::erase_if(retired_variants,
                  [&](auto& v) { return v->done || gpu.Wait(v->future, 0); });
  }
  void Submit() {
    if (!encoder) return;
    Commands cmd(gpu.procs().commandEncoderFinish(encoder.get(), nullptr));
    auto raw = cmd.get();
    gpu.procs().queueSubmit(gpu.queue(), 1, &raw);
    encoder.reset();
    RF_COUNT(submissions, 1);
    // FIFO submit order lets a later success cover earlier retirements.
    auto f = std::make_unique<Fence>();
    f->bytes = std::exchange(retiring_bytes, 0);
    f->buffers.swap(retiring);
    outstanding_bytes += f->bytes;
    if (audit)
      stats.peak_retired_bytes =
          std::max<uint64_t>(stats.peak_retired_bytes, outstanding_bytes);
    auto cb = WGPU_QUEUE_WORK_DONE_CALLBACK_INFO_INIT;
    cb.mode = WGPUCallbackMode_WaitAnyOnly;
    cb.userdata1 = f.get();
    cb.callback = [](WGPUQueueWorkDoneStatus status, WGPUStringView, void* p,
                     void*) {
      auto& f = *static_cast<Fence*>(p);
      f.done = true;
      f.ok = status == WGPUQueueWorkDoneStatus_Success;
    };
    fences.push_back(std::move(f));
    fences.back()->future =
        gpu.procs().queueOnSubmittedWorkDone(gpu.queue(), cb);
    RF_COUNT(fences, 1);
    Reap();
    if (fences.size() > 8) {
      // A successful newer fence covers an earlier rejected fence in queue
      // order.
      gpu.Finish();
      Reap(true);
      if (fences.size() > 8)
        throw std::runtime_error("Dawn retirement budget could not be fenced");
    }
  }
  void EndPass() {
    if (!pass) return;
    gpu.procs().renderPassEncoderEnd(pass.get());
    pass.reset();
  }
  WGPUCommandEncoder EncoderForWork() {
    if (!encoder)
      encoder.reset(
          gpu.procs().deviceCreateCommandEncoder(gpu.device(), nullptr));
    return encoder.get();
  }

  void EnsureTarget(const RfTarget& t) {
    if (target && t.width == width && t.height == height &&
        bool(t.has_depth) == bool(depth) && bool(t.opaque) == opaque)
      return;
    Flush();
    width = t.width;
    height = t.height;
    opaque = t.opaque != 0;
    auto d = WGPU_TEXTURE_DESCRIPTOR_INIT;
    d.size = {std::max(1u, width), std::max(1u, height), 1};
    d.format = WGPUTextureFormat_RGBA8Unorm;
    d.usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc;
    target.reset(gpu.procs().deviceCreateTexture(gpu.device(), &d));
    target_view.reset(gpu.procs().textureCreateView(target.get(), nullptr));
    depth_view.reset();
    depth.reset();
    if (t.has_depth) {
      d.format = WGPUTextureFormat_Depth24Plus;
      d.usage = WGPUTextureUsage_RenderAttachment;
      depth.reset(gpu.procs().deviceCreateTexture(gpu.device(), &d));
      depth_view.reset(gpu.procs().textureCreateView(depth.get(), nullptr));
    }
    BeginPass(WGPUColor{0, 0, 0, opaque ? 1.0 : 0.0}, 1.0f);
  }
  void BeginPass(std::optional<WGPUColor> clear_color = {},
                 std::optional<float> clear_depth = {}) {
    if (pass && !clear_color && !clear_depth) return;
    EndPass();
    auto color = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    color.view = target_view.get();
    color.loadOp = clear_color ? WGPULoadOp_Clear : WGPULoadOp_Load;
    color.storeOp = WGPUStoreOp_Store;
    if (clear_color) color.clearValue = *clear_color;
    auto depth_stencil = WGPU_RENDER_PASS_DEPTH_STENCIL_ATTACHMENT_INIT;
    if (depth_view) {
      depth_stencil.view = depth_view.get();
      depth_stencil.depthLoadOp =
          clear_depth ? WGPULoadOp_Clear : WGPULoadOp_Load;
      depth_stencil.depthStoreOp = WGPUStoreOp_Store;
      if (clear_depth) depth_stencil.depthClearValue = *clear_depth;
    }
    auto d = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
    d.colorAttachmentCount = 1;
    d.colorAttachments = &color;
    if (depth_view) d.depthStencilAttachment = &depth_stencil;
    pass.reset(gpu.procs().commandEncoderBeginRenderPass(EncoderForWork(), &d));
    RF_COUNT(passes, 1);
    active_pipeline = nullptr;
    active_uniform = active_driver = nullptr;
    empty_bound = false;
    bound_vertices.fill(nullptr);
    bound_index = nullptr;
    dynamic_state.reset();
  }

  WGPUBindGroupLayoutEntry LayoutEntry(uint32_t binding, WGPUShaderStage stages,
                                       WGPUBufferBindingType type, bool dynamic,
                                       size_t minimum) {
    auto e = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
    e.binding = binding;
    e.visibility = stages;
    e.buffer.type = type;
    e.buffer.hasDynamicOffset = dynamic;
    e.buffer.minBindingSize = minimum;
    return e;
  }
  GroupLayout Layout(std::span<const WGPUBindGroupLayoutEntry> entries) {
    auto d = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
    d.entryCount = entries.size();
    d.entries = entries.data();
    return GroupLayout(
        gpu.procs().deviceCreateBindGroupLayout(gpu.device(), &d));
  }
  WGPUBindGroupEntry GroupEntry(uint32_t binding, WGPUBuffer buffer,
                                size_t size) {
    auto e = WGPU_BIND_GROUP_ENTRY_INIT;
    e.binding = binding;
    e.buffer = buffer;
    e.size = size;
    return e;
  }
  Group MakeGroup(WGPUBindGroupLayout layout,
                  std::span<const WGPUBindGroupEntry> entries) {
    auto d = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
    d.layout = layout;
    d.entryCount = entries.size();
    d.entries = entries.data();
    RF_COUNT(groups, 1);
    return Group(gpu.procs().deviceCreateBindGroup(gpu.device(), &d));
  }
  PipelineLayout MakePipelineLayout(
      std::span<const WGPUBindGroupLayout> groups) {
    auto d = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
    d.bindGroupLayoutCount = groups.size();
    d.bindGroupLayouts = groups.data();
    return PipelineLayout(
        gpu.procs().deviceCreatePipelineLayout(gpu.device(), &d));
  }
  Shader MakeShader(const std::string& wgsl) {
    auto src = WGPU_SHADER_SOURCE_WGSL_INIT;
    src.code = Text(wgsl);
    auto d = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    d.nextInChain = &src.chain;
    return Shader(gpu.procs().deviceCreateShaderModule(gpu.device(), &d));
  }
  void Install(uint32_t id, Executable executable) {
    Program p;
    p.meta = std::move(executable);
    p.vertex = MakeShader(p.meta.vertex);
    p.fragment = MakeShader(p.meta.fragment);
    auto layout = [&](bool run) {
      auto entries = std::array{
          LayoutEntry(0, WGPUShaderStage_Vertex,
                      run ? WGPUBufferBindingType_ReadOnlyStorage
                          : WGPUBufferBindingType_Uniform,
                      !run, std::max(16u, p.meta.v_bytes)),
          LayoutEntry(1, WGPUShaderStage_Fragment,
                      WGPUBufferBindingType_Uniform, true, p.meta.f_bytes)};
      return Layout({entries.data(), p.meta.f_bytes ? 2u : 1u});
    };
    auto pipeline_layout = [&](const GroupLayout& group) {
      const WGPUBindGroupLayout layouts[] = {group.get(), empty_layout.get(),
                                             driver_layout.get()};
      return MakePipelineLayout(layouts);
    };
    p.ordinary_group = layout(false);
    p.ordinary_layout = pipeline_layout(p.ordinary_group);
    if (!p.meta.run.empty() && p.meta.run_stride == p.meta.v_bytes &&
        p.meta.run_stride >= 16 &&
        p.meta.run_stride <= kPageBytes / kRunCutoff &&
        policy != RunPolicy::kOrdinary && policy != RunPolicy::kRejected &&
        policy != RunPolicy::kPending) {
      p.run = MakeShader(p.meta.run);
      p.run_group = layout(true);
      p.run_layout = pipeline_layout(p.run_group);
    }
    if (!programs.try_emplace(id, std::move(p)).second)
      throw std::runtime_error("duplicate native program artifact");
  }

  GeometryKey AttributeKey(const RfAttribute& a) {
    GeometryKey k;
    k.words = {a.buffer.handle.context_id,
               a.buffer.handle.slot,
               a.buffer.handle.generation,
               a.location,
               a.shader_type,
               a.type,
               a.size,
               a.normalized,
               a.stride,
               0};
    k.wide = {a.buffer.storage_generation, a.buffer.content_version, a.offset,
              0};
    if (!a.buffer.handle.kind) {
      for (int i = 0; i != 4; ++i)
        k.wide[i] = std::bit_cast<uint32_t>(a.constant[i]);
    }
    return k;
  }
  auto FindGeometry(const GeometryKey& key, uint32_t count) {
    return std::find_if(geometry.begin(), geometry.end(),
                        [&](const auto& entry) {
                          return entry.key == key && entry.vertices >= count;
                        });
  }
  void KeepGeometry(GeometryKey key, Buffer b, uint32_t vertices,
                    size_t bytes) {
    geometry.push_front({key, std::move(b), vertices, bytes});
    geometry_bytes += bytes;
    while (geometry.size() > 1 && (geometry.size() > kGeometryEntries ||
                                   geometry_bytes > kGeometryBytes)) {
      auto& e = geometry.back();
      geometry_bytes -= e.bytes;
      Retire(std::move(e.buffer), e.bytes);
      geometry.pop_back();
      hint_count = 0;
    }
  }
  WGPUBuffer PrepareAttribute(const RfAttribute& a, GeometryKey key,
                              uint32_t required) {
    const size_t lanes = Lanes(a.shader_type),
                 component = ComponentBytes(a.type);
    const bool data = a.buffer.handle.kind != 0;
    const size_t stride = a.stride ? a.stride : a.size * component;
    if (!data) required = 1;
    auto existing = FindGeometry(key, required);
    if (existing != geometry.end()) {
      geometry.splice(geometry.begin(), geometry, existing);
      return geometry.front().buffer.get();
    }
    size_t count = required;
    if (data) {
      const size_t available =
          1 + (a.buffer.bytes.len - a.offset - a.size * component) / stride;
      // Prefer a whole small contiguous prefix. Large streams grow with the
      // request and are bounded by the exact source version and resident
      // budget.
      count = std::min(available, std::max<size_t>(required, 2048));
      if (required > 2048)
        count = std::min(available, std::bit_ceil(size_t(required)));
    }
    const size_t bytes = count * lanes * sizeof(float);
    std::vector<float> packed(count * lanes);
    if (data && a.type == 0x1406 && a.size == lanes &&
        stride == lanes * sizeof(float)) {
      std::memcpy(packed.data(), a.buffer.bytes.data + a.offset, bytes);
    } else {
      for (size_t i = 0; i < count; ++i) {
        for (size_t j = 0; j < lanes; ++j) {
          packed[i * lanes + j] =
              !data         ? a.constant[j]
              : j >= a.size ? float(j == 3)
                            : Component(a.buffer.bytes.data + a.offset +
                                            i * stride + j * component,
                                        a.type, a.normalized);
        }
      }
    }
    auto gpu_buffer =
        MakeBuffer(bytes, WGPUBufferUsage_Vertex | WGPUBufferUsage_CopyDst);
    Write(gpu_buffer.get(), 0, packed.data(), bytes);
    RF_COUNT(geometry_upload_bytes, bytes);
    for (auto it = geometry.begin(); it != geometry.end();) {
      if (it->key == key) {
        geometry_bytes -= it->bytes;
        Retire(std::move(it->buffer), it->bytes);
        it = geometry.erase(it);
      } else
        ++it;
    }
    auto b = gpu_buffer.get();
    KeepGeometry(key, std::move(gpu_buffer), count, bytes);
    return b;
  }

  void PrepareIndices(const RfDrawPlan& d, BoundGeometry& g) {
    const bool indexed = d.index_type != 0;
    if (!indexed && d.mode != 2 && d.mode != 6) return;
    GeometryKey key;
    key.words = {d.index.handle.context_id,
                 d.index.handle.slot,
                 d.index.handle.generation,
                 d.mode,
                 d.index_type,
                 d.first,
                 d.count,
                 0,
                 0,
                 1};
    key.wide = {d.index.storage_generation, d.index.content_version,
                d.index_offset, 0};
    g.elements = d.mode == 2   ? d.count + 1
                 : d.mode == 6 ? (d.count - 2) * 3
                               : d.count;
    auto hit = FindGeometry(key, g.elements);
    if (hit != geometry.end()) {
      geometry.splice(geometry.begin(), geometry, hit);
      g.index = geometry.front().buffer.get();
      return;
    }
    auto value = [&](size_t i) {
      if (!indexed) return d.first + uint32_t(i);
      const auto* p = d.index.bytes.data + d.index_offset;
      if (d.index_type == 0x1401) return uint32_t(p[i]);
      if (d.index_type == 0x1403) return uint32_t(Load<uint16_t>(p + i * 2));
      return Load<uint32_t>(p + i * 4);
    };
    std::vector<uint32_t> indices;
    indices.reserve(g.elements);
    if (d.mode == 6) {
      for (uint32_t i = 2; i < d.count; ++i) {
        indices.push_back(value(0));
        indices.push_back(value(i - 1));
        indices.push_back(value(i));
      }
    } else {
      for (uint32_t i = 0; i < d.count; ++i) indices.push_back(value(i));
      if (d.mode == 2) indices.push_back(value(0));
    }
    const size_t bytes = indices.size() * sizeof(uint32_t);
    auto b = MakeBuffer(bytes, WGPUBufferUsage_Index | WGPUBufferUsage_CopyDst);
    g.index = b.get();
    Write(g.index, 0, indices.data(), bytes);
    RF_COUNT(geometry_upload_bytes, bytes);
    KeepGeometry(key, std::move(b), g.elements, bytes);
  }

  BoundGeometry PrepareGeometry(const RfDrawPlan& d) {
    BoundGeometry g;
    g.count = d.attribute_count;
    g.topology = d.mode == 1 ? WGPUPrimitiveTopology_LineList
                 : (d.mode == 2 || d.mode == 3)
                     ? WGPUPrimitiveTopology_LineStrip
                 : d.mode == 5 ? WGPUPrimitiveTopology_TriangleStrip
                               : WGPUPrimitiveTopology_TriangleList;
    std::array<GeometryKey, 16> keys{};
    bool covered = hint_count == g.count && g.count > 0;
    for (size_t i = 0; i < g.count; ++i) {
      const auto& attr = d.attributes[i];
      keys[i] = AttributeKey(attr);
      g.slots[i] = attr.location;
      g.lanes[i] = Lanes(attr.shader_type);
      g.stride[i] = attr.buffer.handle.kind ? g.lanes[i] * 4 : 0;
      covered &= keys[i] == hint[i];
    }
    if (covered) {
      for (size_t i = 0; i < g.count; ++i) {
        auto item = FindGeometry(keys[i], g.stride[i] ? d.vertex_count : 1);
        if (item == geometry.end()) {
          covered = false;
          break;
        }
        g.buffers[i] = item->buffer.get();
        geometry.splice(geometry.begin(), geometry, item);
      }
    }
    if (!covered) {
      for (size_t i = 0; i < g.count; ++i)
        g.buffers[i] =
            PrepareAttribute(d.attributes[i], keys[i], d.vertex_count);
      hint = keys;
      hint_count = g.count;
    }
    PrepareIndices(d, g);
    // A plan can span an executor submission boundary. Hold independent
    // references even if one of its streams just fell out of the cache.
    for (size_t i = 0; i < g.count; ++i) {
      gpu.procs().bufferAddRef(g.buffers[i]);
      g.owned[i].reset(g.buffers[i]);
    }
    if (g.index) {
      gpu.procs().bufferAddRef(g.index);
      g.owned_index.reset(g.index);
    }
    return g;
  }

  std::vector<uint32_t> PipelineKey(const BoundGeometry& g, const RfRaster& r) {
    std::vector<uint32_t> key{uint32_t(g.topology),
                              uint32_t(g.index != nullptr),
                              r.flags & ~RF_SCISSOR,
                              r.color_mask,
                              r.depth_func,
                              r.front_face,
                              r.cull_face,
                              r.blend_src_rgb,
                              r.blend_dst_rgb,
                              r.blend_src_alpha,
                              r.blend_dst_alpha,
                              r.blend_equation_rgb,
                              r.blend_equation_alpha,
                              std::bit_cast<uint32_t>(r.polygon_offset_factor),
                              std::bit_cast<uint32_t>(r.polygon_offset_units),
                              uint32_t(bool(depth)),
                              uint32_t(opaque)};
    for (size_t i = 0; i < g.count; ++i) {
      key.push_back(g.slots[i]);
      key.push_back(g.lanes[i]);
      key.push_back(g.stride[i]);
    }
    return key;
  }
  WGPURenderPipeline GetPipeline(Program& p, const BoundGeometry& g,
                                 const RfRaster& r, bool run) {
    auto key = PipelineKey(g, r);
    if (run) {
      if (!p.run) return nullptr;
      if (auto found = p.variants.find(key); found != p.variants.end()) {
        if (!found->second->done) gpu.Wait(found->second->future, 0);
        if (!found->second->done)
          RF_COUNT(run_pending, 1);
        else if (!found->second->pipeline)
          RF_COUNT(run_rejected, 1);
        return found->second->pipeline.get();
      }
    } else if (auto found = p.ordinary.find(key); found != p.ordinary.end()) {
      return found->second.get();
    }
    std::array<WGPUVertexAttribute, 16> attrs{};
    std::array<WGPUVertexBufferLayout, 16> streams{};
    for (size_t i = 0; i < g.count; ++i) {
      attrs[i] = WGPU_VERTEX_ATTRIBUTE_INIT;
      attrs[i].format = Format(g.lanes[i]);
      attrs[i].shaderLocation = g.slots[i];
      streams[i] = WGPU_VERTEX_BUFFER_LAYOUT_INIT;
      streams[i].arrayStride = g.stride[i];
      streams[i].stepMode = WGPUVertexStepMode_Vertex;
      streams[i].attributes = &attrs[i];
      streams[i].attributeCount = 1;
    }
    auto target = WGPU_COLOR_TARGET_STATE_INIT;
    target.format = WGPUTextureFormat_RGBA8Unorm;
    target.writeMask = r.color_mask & (opaque ? 7 : 15);
    auto blend = WGPU_BLEND_STATE_INIT;
    if (r.flags & RF_BLEND) {
      blend.color = {BlendOp(r.blend_equation_rgb),
                     BlendFactor(r.blend_src_rgb, false),
                     BlendFactor(r.blend_dst_rgb, false)};
      blend.alpha = {BlendOp(r.blend_equation_alpha),
                     BlendFactor(r.blend_src_alpha, true),
                     BlendFactor(r.blend_dst_alpha, true)};
      target.blend = &blend;
    }
    auto fragment = WGPU_FRAGMENT_STATE_INIT;
    fragment.module = p.fragment.get();
    fragment.entryPoint = Text(p.meta.fragment_entry);
    fragment.targetCount = 1;
    fragment.targets = &target;
    auto dp = WGPU_DEPTH_STENCIL_STATE_INIT;
    dp.format = WGPUTextureFormat_Depth24Plus;
    dp.depthWriteEnabled =
        (r.flags & RF_DEPTH_TEST) && (r.flags & RF_DEPTH_WRITE)
            ? WGPUOptionalBool_True
            : WGPUOptionalBool_False;
    dp.depthCompare = r.flags & RF_DEPTH_TEST ? Compare(r.depth_func)
                                              : WGPUCompareFunction_Always;
    if ((r.flags & RF_POLYGON_OFFSET) &&
        std::isfinite(r.polygon_offset_units) &&
        std::isfinite(r.polygon_offset_factor)) {
      dp.depthBias =
          std::clamp<double>(r.polygon_offset_units, INT32_MIN, INT32_MAX);
      dp.depthBiasSlopeScale = r.polygon_offset_factor;
    }
    auto desc = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    desc.layout = run ? p.run_layout.get() : p.ordinary_layout.get();
    desc.vertex.module = run ? p.run.get() : p.vertex.get();
    desc.vertex.entryPoint = Text(run ? p.meta.run_entry : p.meta.vertex_entry);
    desc.vertex.bufferCount = g.count;
    desc.vertex.buffers = streams.data();
    desc.primitive.topology = g.topology;
    if (g.index && (g.topology == WGPUPrimitiveTopology_LineStrip ||
                    g.topology == WGPUPrimitiveTopology_TriangleStrip))
      desc.primitive.stripIndexFormat = WGPUIndexFormat_Uint32;
    desc.primitive.frontFace =
        r.front_face == 0x901 ? WGPUFrontFace_CW : WGPUFrontFace_CCW;
    if ((r.flags & RF_CULL) && g.topology != WGPUPrimitiveTopology_LineList &&
        g.topology != WGPUPrimitiveTopology_LineStrip)
      desc.primitive.cullMode =
          r.cull_face == 0x404 ? WGPUCullMode_Front : WGPUCullMode_Back;
    desc.depthStencil = depth ? &dp : nullptr;
    desc.fragment = &fragment;
    RF_COUNT(pipelines, 1);
    if (!run)
      return p.ordinary
          .emplace(std::move(key),
                   Pipeline(gpu.procs().deviceCreateRenderPipeline(gpu.device(),
                                                                   &desc)))
          .first->second.get();
    auto owner = std::make_unique<Program::Variant>();
    auto* variant = owner.get();
    p.variants.emplace(std::move(key), std::move(owner));
    auto cb = WGPU_CREATE_RENDER_PIPELINE_ASYNC_CALLBACK_INFO_INIT;
    cb.mode = WGPUCallbackMode_WaitAnyOnly;
    cb.userdata1 = variant;
    cb.callback = [](WGPUCreatePipelineAsyncStatus status,
                     WGPURenderPipeline pipeline, WGPUStringView, void* out,
                     void*) {
      auto& v = *static_cast<Program::Variant*>(out);
      if (status == WGPUCreatePipelineAsyncStatus_Success)
        v.pipeline.reset(pipeline);
      v.done = true;
    };
    variant->future =
        gpu.procs().deviceCreateRenderPipelineAsync(gpu.device(), &desc, cb);
    gpu.Wait(variant->future, policy == RunPolicy::kReady ? UINT64_MAX : 0);
    if (!variant->done)
      RF_COUNT(run_pending, 1);
    else if (!variant->pipeline)
      RF_COUNT(run_rejected, 1);
    return variant->pipeline.get();
  }

  WGPUBindGroup Driver(const RfRaster& r, uint32_t count) {
    const size_t bytes = std::max(32u, count);
    const std::array<uint32_t, 4> key{
        std::bit_cast<uint32_t>(r.depth_range[0]),
        std::bit_cast<uint32_t>(r.depth_range[1]),
        ((height & 65535) << 16) | (width & 65535), uint32_t(bytes)};
    auto it = std::find_if(drivers.begin(), drivers.end(),
                           [&](auto& b) { return b.key == key; });
    if (it != drivers.end()) {
      drivers.splice(drivers.begin(), drivers, it);
    } else {
      std::vector<uint32_t> data(Align(bytes, 4) / 4);
      std::copy_n(key.begin(), 3, data.begin());
      data[3] = 0x817f7f7f;
      data[4] = 1u << 20;
      auto buffer =
          MakeBuffer(bytes, WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst);
      Write(buffer.get(), 0, data.data(), bytes);
      auto entry = GroupEntry(0, buffer.get(), bytes);
      auto group = MakeGroup(driver_layout.get(), {&entry, 1});
      drivers.push_front({key, std::move(buffer), std::move(group)});
      size_t driver_bytes = 0;
      for (const auto& b : drivers) driver_bytes += b.key[3];
      while (drivers.size() > 1 &&
             (drivers.size() > 32 || driver_bytes > 65536)) {
        auto& old = drivers.back();
        if (old.group.get() == active_driver) active_driver = nullptr;
        driver_bytes -= old.key[3];
        Retire(std::move(old.buffer), old.key[3]);
        drivers.pop_back();
      }
    }
    return drivers.front().group.get();
  }

  Slot Stage(Stream& stream, WGPUBufferUsage usage, const void* data,
             size_t bytes, size_t alignment, size_t page_size = kPageBytes) {
    if (bytes > page_size)
      throw std::runtime_error("Dawn staging record exceeds page capacity");
    auto new_page = [&] {
      stream.pages.push_back(
          {MakeBuffer(page_size, usage | WGPUBufferUsage_CopyDst),
           std::vector<uint8_t>(page_size), 0, 0});
    };
    if (stream.index == stream.pages.size()) new_page();
    auto* page = &stream.pages[stream.index];
    size_t begin = Align(page->next, alignment);
    if (begin + bytes > page_size) {
      ++stream.index;
      if (stream.index == stream.pages.size()) new_page();
      page = &stream.pages[stream.index];
      begin = 0;
    }
    std::memcpy(page->staging.data() + begin, data, bytes);
    page->end = begin + bytes;
    page->next = page->end;
    return {stream.index, uint32_t(begin)};
  }
  Slot VertexRow(Program& p, RfBytes data) {
    if (data.len <= last_v.size() && &p == last_v_program &&
        data.len == last_v_len && Same(last_v.data(), data.data, data.len))
      return last_v_slot;
    const std::array<uint8_t, 16> zero{};
    auto slot = Stage(vertices, WGPUBufferUsage_Uniform,
                      data.len ? data.data : zero.data(),
                      std::max(zero.size(), data.len),
                      gpu.limits().minUniformBufferOffsetAlignment);
    RF_COUNT(vertex_uniform_bytes, data.len);
    if (data.len <= last_v.size()) {
      if (data.len) std::memcpy(last_v.data(), data.data, data.len);
      last_v_program = &p;
      last_v_len = data.len;
      last_v_slot = slot;
    } else
      last_v_program = nullptr;
    return slot;
  }
  Slot FragmentRow(const PreparedDraw& d) {
    if (d.fragment.empty()) return {};
    if (d.program == last_f_program && d.f_version != UINT64_MAX &&
        d.f_version == last_f_version)
      return last_f_slot;
    last_f_slot =
        Stage(fragments, WGPUBufferUsage_Uniform, d.fragment.data(),
              d.fragment.size(), gpu.limits().minUniformBufferOffsetAlignment);
    RF_COUNT(fragment_uniform_bytes, d.fragment.size());
    last_f_program = d.program;
    last_f_version = d.f_version;
    return last_f_slot;
  }
  WGPUBindGroup UniformGroup(Program& p, Slot v, Slot f, bool run) {
    auto& groups = run ? p.run_bindings : p.ordinary_bindings;
    // A storage chunk gets an exclusive page at offset zero.
    auto found = groups.find({v.page, f.page});
    if (found != groups.end()) return found->second.get();
    auto& stream = run ? storage : vertices;
    auto entries = std::array{
        GroupEntry(0, stream.pages[v.page].gpu.get(),
                   run ? kPageBytes : std::max(16u, p.meta.v_bytes)),
        GroupEntry(1,
                   p.meta.f_bytes ? fragments.pages[f.page].gpu.get() : nullptr,
                   p.meta.f_bytes)};
    return groups
        .emplace(BindKey{v.page, f.page},
                 MakeGroup(run ? p.run_group.get() : p.ordinary_group.get(),
                           {entries.data(), p.meta.f_bytes ? 2u : 1u}))
        .first->second.get();
  }

  bool Scissor(const RfRaster& r) {
    auto clamp = [](int64_t x, uint32_t size) {
      return uint32_t(std::clamp<int64_t>(x, 0, size));
    };
    const bool on = r.flags & RF_SCISSOR;
    const auto left = on ? clamp(r.scissor[0], width) : 0;
    const auto bottom = on ? clamp(r.scissor[1], height) : 0;
    const auto right =
        on ? clamp(int64_t(r.scissor[0]) + r.scissor[2], width) : width;
    const auto top =
        on ? clamp(int64_t(r.scissor[1]) + r.scissor[3], height) : height;
    gpu.procs().renderPassEncoderSetScissorRect(pass.get(), left, bottom,
                                                right - left, top - bottom);
    return right > left && top > bottom;
  }
  void Bind(const PreparedDraw& d, WGPURenderPipeline pipeline,
            WGPUBindGroup group, std::array<uint32_t, 2> new_offsets,
            uint32_t count, bool run) {
    BeginPass();
    if (active_pipeline != pipeline) {
      gpu.procs().renderPassEncoderSetPipeline(pass.get(), pipeline);
      active_pipeline = pipeline;
      active_uniform = nullptr;
    }
    if (!dynamic_state || !Same(&*dynamic_state, &d.raster, sizeof(RfRaster))) {
      const auto& r = d.raster;
      gpu.procs().renderPassEncoderSetViewport(
          pass.get(), r.viewport[0], r.viewport[1], r.viewport[2],
          r.viewport[3], r.depth_range[0], r.depth_range[1]);
      Scissor(r);
      const auto alpha = r.blend_color[3];
      const auto const_alpha = [](auto factor) {
        return factor == 0x8003 || factor == 0x8004;
      };
      const bool use_alpha =
          const_alpha(r.blend_src_rgb) || const_alpha(r.blend_dst_rgb);
      const WGPUColor blend{use_alpha ? alpha : r.blend_color[0],
                            use_alpha ? alpha : r.blend_color[1],
                            use_alpha ? alpha : r.blend_color[2], alpha};
      if (r.flags & RF_BLEND)
        gpu.procs().renderPassEncoderSetBlendConstant(pass.get(), &blend);
      dynamic_state = r;
    }
    if (active_uniform != group || new_offsets != offsets) {
      gpu.procs().renderPassEncoderSetBindGroup(pass.get(), 0, group, count,
                                                new_offsets.data());
      active_uniform = group;
      offsets = new_offsets;
      RF_COUNT(slot0_binds, 1);
    }
    if (!empty_bound) {
      gpu.procs().renderPassEncoderSetBindGroup(pass.get(), 1,
                                                empty_group.get(), 0, nullptr);
      empty_bound = true;
    }
    if (active_driver != d.driver) {
      gpu.procs().renderPassEncoderSetBindGroup(pass.get(), 2, d.driver, 0,
                                                nullptr);
      active_driver = d.driver;
      RF_COUNT(driver_binds, 1);
    }
    for (size_t i = 0; i < d.geometry.count; ++i) {
      if (bound_vertices[i] == d.geometry.buffers[i]) continue;
      gpu.procs().renderPassEncoderSetVertexBuffer(
          pass.get(), i, d.geometry.buffers[i], 0, WGPU_WHOLE_SIZE);
      bound_vertices[i] = d.geometry.buffers[i];
      RF_COUNT(vertex_binds, 1);
    }
    if (d.geometry.index && bound_index != d.geometry.index) {
      gpu.procs().renderPassEncoderSetIndexBuffer(pass.get(), d.geometry.index,
                                                  WGPUIndexFormat_Uint32, 0,
                                                  WGPU_WHOLE_SIZE);
      bound_index = d.geometry.index;
      RF_COUNT(index_binds, 1);
    }
    (void)run;
  }
  void Emit(const PreparedDraw& d, uint32_t instances) {
    if (d.geometry.index)
      gpu.procs().renderPassEncoderDrawIndexed(pass.get(), d.geometry.elements,
                                               instances, 0, 0, 0);
    else
      gpu.procs().renderPassEncoderDraw(pass.get(), d.count, instances, d.first,
                                        0);
    RF_COUNT(physical_draws, 1);
  }
  void Encode(const PreparedDraw& d, RfBytes data) {
    // Queue writes are ordered relative to earlier command submissions. Rewind
    // the bounded pages only after submitting the preceding commands.
    const auto exhausted = [&](const Stream& stream, size_t bytes) {
      return stream.index + 1 == kMaxUniformPages &&
             Align(stream.pages[stream.index].next,
                   gpu.limits().minUniformBufferOffsetAlignment) +
                     bytes >
                 kPageBytes;
    };
    if (exhausted(vertices, std::max<size_t>(16, data.len)) ||
        exhausted(fragments, d.fragment.size()))
      FlushEncoded();
    auto f = FragmentRow(d);
    auto v = VertexRow(*d.program, data);
    auto group = UniformGroup(*d.program, v, f, false);
    Bind(d, d.pipeline, group, {v.offset, f.offset}, d.fragment.empty() ? 1 : 2,
         false);
    Emit(d, 1);
  }
  uint32_t MaxRows(uint32_t stride) const {
    return std::min<uint64_t>(
        kRunRows, std::min<uint64_t>(kPageBytes,
                                     gpu.limits().maxStorageBufferBindingSize) /
                      stride);
  }
  void DrainRows() {
    if (!pending || !pending->rows) return;
    auto& p = *pending;
    if (p.rows >= kRunCutoff && p.draw.variant &&
        storage.index < kMaxRunPages) {
      const auto f = FragmentRow(p.draw);
      auto& stream = storage;
      if (stream.index < stream.pages.size() && stream.pages[stream.index].end)
        ++stream.index;
      if (stream.index < kMaxRunPages) {
        auto v = Stage(stream, WGPUBufferUsage_Storage, slab.data(),
                       slab.size(), kPageBytes);
        auto group = UniformGroup(*p.draw.program, v, f, true);
        Bind(p.draw, p.draw.variant, group, {f.offset, 0},
             p.draw.fragment.empty() ? 0 : 1, true);
        Emit(p.draw, p.rows);
        RF_COUNT(fused_rows, p.rows);
        p.rows = 0;
        slab.clear();
        return;
      }
    }
    for (uint32_t i = 0; i < p.rows; ++i)
      Encode(p.draw, {slab.data() + i * p.stride, p.stride});
    p.rows = 0;
    slab.clear();
  }
  void Break() {
    if (policy == RunPolicy::kAuto && pending && pending->rows &&
        !storage.index) {
      if (pending->rows < kRunCutoff) {
        if (++short_runs >= kRunCutoff) {
          short_runs = 0;
          backoff = 64;
        }
      } else {
        short_runs = 0;
      }
    }
    DrainRows();
    pending.reset();
    ordinary_template.reset();
  }
  void Append(RfBytes row) {
    if (pending->rows == MaxRows(pending->stride)) DrainRows();
    slab.insert(slab.end(), row.data, row.data + row.len);
    ++pending->rows;
  }

  uint32_t Draw(const RfDrawPlan& d) {
    Break();
    const bool line = d.mode >= 1 && d.mode <= 3;
    if (d.mode == 0 || (d.raster.flags & (RF_STENCIL | RF_DEPTH_CLAMP)))
      return RF_UNSUPPORTED;
    if ((d.mode == 6 && d.count < 3) || (d.mode == 2 && d.count < 2) ||
        (!line && (d.raster.flags & RF_CULL) && d.raster.cull_face == 0x408))
      return RF_OK;
    const auto& r = d.raster;
    if (!d.target.width || !d.target.height || !r.viewport[2] ||
        !r.viewport[3] || r.viewport[0] >= int64_t(d.target.width) ||
        r.viewport[1] >= int64_t(d.target.height) ||
        int64_t(r.viewport[0]) + r.viewport[2] <= 0 ||
        int64_t(r.viewport[1]) + r.viewport[3] <= 0)
      return RF_OK;
    // WebGPU needs an increasing depth range. Divergent transforms are not
    // silently clamped into a different result.
    if (r.depth_range[0] > r.depth_range[1] || r.viewport[0] < 0 ||
        r.viewport[1] < 0 ||
        int64_t(r.viewport[0]) + r.viewport[2] > d.target.width ||
        int64_t(r.viewport[1]) + r.viewport[3] > d.target.height)
      return RF_UNSUPPORTED;
    auto program = programs.find(d.artifact);
    if (program == programs.end()) return RF_INVALID_ABI;
    auto& p = program->second;
    EnsureTarget(d.target);
    PreparedDraw plan;
    plan.program = &p;
    plan.raster = r;
    plan.geometry = PrepareGeometry(d);
    plan.first = d.first;
    plan.count = d.count;
    plan.f_version = d.fragment_version;
    if (p.meta.f_bytes) {
      if (d.fragment.len < p.meta.f_bytes) return RF_INVALID_ABI;
      plan.fragment.assign(d.fragment.data, d.fragment.data + p.meta.f_bytes);
    }
    plan.pipeline = GetPipeline(p, plan.geometry, r, false);
    plan.driver = Driver(r, p.meta.driver_bytes);
    const bool suppressed = backoff != 0;
    if (suppressed) --backoff;
    if (!suppressed && d.mode == 4 && d.vertex.len &&
        d.vertex.len == p.meta.run_stride) {
      if (policy == RunPolicy::kRejected) RF_COUNT(run_rejected, 1);
      if (policy == RunPolicy::kPending) RF_COUNT(run_pending, 1);
      if (policy == RunPolicy::kReady ||
          (policy == RunPolicy::kAuto && prior_draws >= kRunWindow))
        plan.variant = GetPipeline(p, plan.geometry, r, true);
    }
    ++frame_draws;
    RF_COUNT(logical_draws, 1);
    if (plan.variant && MaxRows(d.vertex.len) >= kRunCutoff) {
      pending.emplace(
          PendingRun{std::move(plan), static_cast<uint32_t>(d.vertex.len), 0});
      Append(d.vertex);
    } else {
      Encode(plan, d.vertex);
      ordinary_template.emplace(std::move(plan));
    }
    return RF_OK;
  }
  uint32_t Repeat(RfBytes vertex) {
    if (!pending && !ordinary_template) return RF_UNSUPPORTED;
    ++frame_draws;
    RF_COUNT(logical_draws, 1);
    if (pending) {
      if (vertex.len != pending->stride) return RF_INVALID_ABI;
      Append(vertex);
    } else {
      Encode(*ordinary_template, vertex);
    }
    return RF_OK;
  }

  void ClearStream(const RfClearPlan& clear, uint32_t mask, bool write_depth) {
    if (!clear_shader) {
      clear_shader = MakeShader(kClearShader);
      auto entry = LayoutEntry(0, WGPUShaderStage_Fragment,
                               WGPUBufferBindingType_Uniform, true, 32);
      clear_layout = Layout({&entry, 1});
      auto raw = clear_layout.get();
      clear_pipeline_layout = MakePipelineLayout({&raw, 1});
    }
    const uint32_t key = mask | (write_depth ? 16 : 0) | (depth ? 32 : 0);
    auto it = clear_pipelines.find(key);
    if (it == clear_pipelines.end()) {
      auto target = WGPU_COLOR_TARGET_STATE_INIT;
      target.format = WGPUTextureFormat_RGBA8Unorm;
      target.writeMask = mask;
      auto fragment = WGPU_FRAGMENT_STATE_INIT;
      fragment.module = clear_shader.get();
      fragment.entryPoint = Text(write_depth ? "colorDepth" : "color");
      fragment.targetCount = 1;
      fragment.targets = &target;
      auto dp = WGPU_DEPTH_STENCIL_STATE_INIT;
      dp.format = WGPUTextureFormat_Depth24Plus;
      dp.depthWriteEnabled =
          write_depth ? WGPUOptionalBool_True : WGPUOptionalBool_False;
      dp.depthCompare = WGPUCompareFunction_Always;
      auto p = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
      p.layout = clear_pipeline_layout.get();
      p.vertex.module = clear_shader.get();
      p.vertex.entryPoint = Text("vertex");
      p.fragment = &fragment;
      p.depthStencil = depth ? &dp : nullptr;
      it = clear_pipelines
               .emplace(key, Pipeline(gpu.procs().deviceCreateRenderPipeline(
                                 gpu.device(), &p)))
               .first;
      RF_COUNT(pipelines, 1);
    }
    const std::array params{clear.color[0],
                            clear.color[1],
                            clear.color[2],
                            clear.color[3],
                            clear.depth,
                            0.f,
                            0.f,
                            0.f};
    const auto alignment = gpu.limits().minUniformBufferOffsetAlignment;
    auto slot = Stage(clears, WGPUBufferUsage_Uniform, params.data(),
                      sizeof(params), alignment, 16 * alignment);
    auto g = clear_groups.find(slot.page);
    if (g == clear_groups.end()) {
      auto entry =
          GroupEntry(0, clears.pages[slot.page].gpu.get(), sizeof(params));
      g = clear_groups
              .emplace(slot.page, MakeGroup(clear_layout.get(), {&entry, 1}))
              .first;
    }
    BeginPass();
    gpu.procs().renderPassEncoderSetPipeline(pass.get(), it->second.get());
    gpu.procs().renderPassEncoderSetViewport(pass.get(), 0, 0, width, height, 0,
                                             1);
    if (Scissor(clear.raster)) {
      gpu.procs().renderPassEncoderSetBindGroup(pass.get(), 0, g->second.get(),
                                                1, &slot.offset);
      gpu.procs().renderPassEncoderDraw(pass.get(), 3, 1, 0, 0);
    }
    dynamic_state.reset();
    active_pipeline = nullptr;
    active_uniform = nullptr;
    active_driver = nullptr;
    empty_bound = false;
  }

  void Clear(const RfClearPlan& c) {
    Break();
    if (!c.target.width || !c.target.height) return;
    EnsureTarget(c.target);
    const uint32_t channels = opaque ? 7 : 15;
    const uint32_t mask = c.mask & kColor ? c.raster.color_mask & channels : 0;
    const bool write_depth = c.mask & kDepth && c.target.has_depth &&
                             c.raster.flags & RF_DEPTH_WRITE;
    if (!mask && !write_depth) return;
    if (!(c.raster.flags & RF_SCISSOR) && (mask == channels || !mask)) {
      std::optional<WGPUColor> color;
      if (mask)
        color = WGPUColor{c.color[0], c.color[1], c.color[2],
                          opaque ? 1.0 : c.color[3]};
      BeginPass(color, write_depth ? std::optional(c.depth) : std::nullopt);
    } else {
      ClearStream(c, mask, write_depth);
    }
  }

  void FlushStream(Stream& stream, uint64_t Stats::* bytes) {
    for (auto& page : stream.pages) {
      if (!page.end) break;
      Write(page.gpu.get(), 0, page.staging.data(), page.end);
      if (audit) stats.*bytes += page.end;
    }
    stream.Rewind();
  }
  void FlushEncoded() {
    if (!encoder) return;
    EndPass();
    FlushStream(vertices, &Stats::uniform_upload_bytes);
    FlushStream(fragments, &Stats::uniform_upload_bytes);
    FlushStream(storage, &Stats::storage_upload_bytes);
    FlushStream(clears, &Stats::clear_upload_bytes);
    Submit();
    last_v_program = last_f_program = nullptr;
  }
  void Flush() {
    Break();
    if (!encoder) return;
    FlushEncoded();
    prior_draws = std::exchange(frame_draws, 0);
  }
  uint32_t Barrier(uint32_t reason) {
    if (reason == RF_DISCARD) {
      pending.reset();
      ordinary_template.reset();
      slab.clear();
      return RF_OK;
    }
    if (reason == RF_BREAK) Break();
    if (reason == RF_FLUSH || reason == RF_FINISH) {
      gpu.Poll();
      if (gpu.Lost()) return RF_DEVICE_FAILED;
      Flush();
    }
    if (reason == RF_FINISH) {
      gpu.Finish();
      Reap(true);
    }
    return RF_OK;
  }
  void Read(const RfReadPlan& r, uint8_t* bytes, size_t size) {
    if (r.required_bytes != size)
      throw std::runtime_error("native readback size mismatch");
    EnsureTarget(r.target);
    Flush();
    const size_t row = size_t(r.width) * 4, pitch = Align(row, 256);
    auto staging = MakeBuffer(
        pitch * r.height, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    auto source = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    source.texture = target.get();
    // The shared ANGLE WGSL renders GL y=0 into Dawn row zero.
    source.origin = {r.x, r.y, 0};
    auto dest = WGPU_TEXEL_COPY_BUFFER_INFO_INIT;
    dest.buffer = staging.get();
    dest.layout.bytesPerRow = pitch;
    dest.layout.rowsPerImage = r.height;
    WGPUExtent3D extent{r.width, r.height, 1};
    gpu.procs().commandEncoderCopyTextureToBuffer(EncoderForWork(), &source,
                                                  &dest, &extent);
    RF_COUNT(copies, 1);
    Submit();
    bool ok = false;
    auto cb = WGPU_BUFFER_MAP_CALLBACK_INFO_INIT;
    cb.mode = WGPUCallbackMode_WaitAnyOnly;
    cb.userdata1 = &ok;
    cb.callback = [](WGPUMapAsyncStatus status, WGPUStringView, void* out,
                     void*) {
      *static_cast<bool*>(out) = status == WGPUMapAsyncStatus_Success;
    };
    if (!gpu.Wait(gpu.procs().bufferMapAsync(staging.get(), WGPUMapMode_Read, 0,
                                             pitch * r.height, cb)) ||
        !ok)
      throw std::runtime_error("Dawn readback map failed");
    const auto* data =
        static_cast<const uint8_t*>(gpu.procs().bufferGetConstMappedRange(
            staging.get(), 0, pitch * r.height));
    if (!data) throw std::runtime_error("Dawn readback mapped range was null");
    for (uint32_t i = 0; i < r.height; ++i)
      std::memcpy(bytes + i * row, data + i * pitch, row);
    gpu.procs().bufferUnmap(staging.get());
    Reap();
  }

  template <class F>
  RfStatus Guard(F f) noexcept {
    try {
      if (broken || gpu.Lost()) return RF_DEVICE_FAILED;
      return f();
    } catch (const std::exception& e) {
      broken = true;
      try {
        error = e.what();
      } catch (...) {
      }
      return RF_DEVICE_FAILED;
    } catch (...) {
      broken = true;
      return RF_DEVICE_FAILED;
    }
  }
#undef RF_COUNT
};

Host::Host(Device& d, RunPolicy policy, bool audit)
    : state_(std::make_unique<State>(d, policy, audit)) {}
Host::~Host() = default;
const Stats& Host::stats() const { return state_->stats; }
const std::string& Host::error() const { return state_->error; }
void Host::Install(uint32_t id, Executable program) {
  state_->Break();
  state_->Install(id, std::move(program));
}
void Host::Release(uint32_t id) {
  state_->Break();
  state_->Release(id);
}

RfExecutorV1 Host::Executor() {
  return {1,
          sizeof(RfExecutorV1),
          state_.get(),
          [](void* h, const RfDrawPlan* plan) -> RfStatus {
            auto& s = *static_cast<State*>(h);
            return s.Guard([&] { return s.Draw(*plan); });
          },
          [](void* h, RfBytes bytes) -> RfStatus {
            auto& s = *static_cast<State*>(h);
            return s.Guard([&] { return s.Repeat(bytes); });
          },
          [](void* h, const RfClearPlan* plan) -> RfStatus {
            auto& s = *static_cast<State*>(h);
            return s.Guard([&] {
              s.Clear(*plan);
              return RF_OK;
            });
          },
          [](void* h, uint32_t reason) -> RfStatus {
            auto& s = *static_cast<State*>(h);
            return s.Guard([&] { return s.Barrier(reason); });
          },
          [](void* h, const RfReadPlan* plan, uint8_t* data,
             size_t len) -> RfStatus {
            auto& s = *static_cast<State*>(h);
            return s.Guard([&] {
              s.Read(*plan, data, len);
              return RF_OK;
            });
          }};
}
}  // namespace refral
