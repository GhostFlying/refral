#include "host.h"

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstring>
#include <deque>
#include <iterator>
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
constexpr uint32_t kFirstRunBackoff = 128;
constexpr uint32_t kMaxRunBackoff = 1024;
constexpr size_t kMaxRunPages = 16;
constexpr size_t kMaxUniformPages = 64;
constexpr size_t kSampledGroupCapacity = 64;
constexpr uint32_t kColor = 0x4000, kDepth = 0x100, kStencil = 0x400;
constexpr uint32_t kGlDepth16 = 0x81a5, kGlStencil8 = 0x8d48,
                   kGlDepthStencil = 0x84f9, kGlSrgb8Alpha8 = 0x8c43;
constexpr auto kDepthFormat = WGPUTextureFormat_Depth24PlusStencil8;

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
constexpr std::string_view kFragmentUniformBinding = "@group(0) @binding(1)";
constexpr std::string_view kFragmentUniformDeclaration =
    "@group(0) @binding(1) var<uniform> ANGLE_defaultUniformBlock : "
    "ANGLE_DefaultUniformBlock;";

// Match only the pinned ANGLE generator's full, unique declaration, outside
// WGSL comments. Custom compiler formatting or future generator changes can
// safely keep the original combined layout.
constexpr size_t FragmentUniformDeclaration(std::string_view source) {
  size_t found = source.npos;
  size_t depth = 0;
  for (size_t i = 0; i < source.size();) {
    if (!depth && (i == 0 || source[i - 1] == '\n') &&
        source.substr(i).starts_with(kFragmentUniformDeclaration) &&
        (source.size() == i + kFragmentUniformDeclaration.size() ||
         source[i + kFragmentUniformDeclaration.size()] == '\n')) {
      if (found != source.npos) return source.npos;
      found = i;
      i += kFragmentUniformDeclaration.size();
    } else if (!depth && source.substr(i).starts_with("//")) {
      const size_t end = source.find('\n', i);
      i = end == source.npos ? source.size() : end + 1;
    } else if (source.substr(i).starts_with("/*")) {
      ++depth;
      i += 2;
    } else if (depth && source.substr(i).starts_with("*/")) {
      --depth;
      i += 2;
    } else {
      ++i;
    }
  }
  return depth ? source.npos : found;
}
static_assert(FragmentUniformDeclaration(kFragmentUniformDeclaration) == 0);
static_assert(FragmentUniformDeclaration("var<uniform> other : f32;") ==
              std::string_view::npos);
static_assert(FragmentUniformDeclaration(
                  "/* /* nested */\n"
                  "@group(0) @binding(1) var<uniform> ANGLE_defaultUniformBlock"
                  " : ANGLE_DefaultUniformBlock;\n*/") ==
              std::string_view::npos);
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
WGPUStencilOperation StencilOp(uint32_t op) {
  switch (op) {
    case 0:
      return WGPUStencilOperation_Zero;
    case 0x1e01:
      return WGPUStencilOperation_Replace;
    case 0x1e02:
      return WGPUStencilOperation_IncrementClamp;
    case 0x1e03:
      return WGPUStencilOperation_DecrementClamp;
    case 0x150a:
      return WGPUStencilOperation_Invert;
    case 0x8507:
      return WGPUStencilOperation_IncrementWrap;
    case 0x8508:
      return WGPUStencilOperation_DecrementWrap;
    default:
      return WGPUStencilOperation_Keep;
  }
}
WGPUStencilFaceState StencilFace(const RfStencilFace& face) {
  return {Compare(face.func), StencilOp(face.fail), StencilOp(face.depth_fail),
          StencilOp(face.pass)};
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

uint32_t IndexValue(const RfDrawPlan& d, uint32_t i) {
  if (!d.index_type) return d.first + i;
  const auto* p = d.index.bytes.data + d.index_offset;
  if (d.index_type == 0x1401) return p[i];
  if (d.index_type == 0x1403) return Load<uint16_t>(p + size_t(i) * 2);
  return Load<uint32_t>(p + size_t(i) * 4);
}

constexpr uint32_t kPrimitiveBatch = 8192;
using PipelineKeyWords = std::array<uint32_t, 21 + 10 + 16>;

template <class T, size_t N>
size_t HashWords(const std::array<T, N>& words,
                 size_t hash = 14695981039346656037ull) {
  for (auto word : words) hash = (hash ^ word) * 1099511628211ull;
  return hash;
}
struct ArrayHash {
  template <class T, size_t N>
  size_t operator()(const std::array<T, N>& words) const {
    return HashWords(words);
  }
};

struct GeometryKey {
  std::array<uint32_t, 10> words{};
  std::array<uint64_t, 4> wide{};
  bool operator==(const GeometryKey&) const = default;
};
struct PointGatherKey {
  uint32_t context = 0, slot = 0, generation = 0, type = 0, count = 0;
  uint64_t storage = 0, version = 0;
  size_t offset = 0;
  bool operator==(const PointGatherKey&) const = default;
};
struct GeometryCacheKey {
  GeometryKey key;
  std::optional<PointGatherKey> gather;
  bool operator==(const GeometryCacheKey&) const = default;
};
struct GeometryHash {
  size_t operator()(const GeometryCacheKey& k) const {
    const auto hash = HashWords(k.key.wide, HashWords(k.key.words));
    if (!k.gather) return hash;
    const auto& g = *k.gather;
    return HashWords(std::array<uint64_t, 8>{g.context, g.slot, g.generation,
                                           g.type, g.count, g.storage,
                                           g.version, g.offset}, hash);
  }
};
struct GeometryEntry {
  GeometryCacheKey key;
  Buffer buffer;
  uint32_t vertices;
  size_t bytes;
};
struct BoundGeometry {
  std::array<WGPUBuffer, 16> buffers{};
  std::array<uint32_t, 16> slots{}, lanes{}, stride{};
  size_t count = 0;
  WGPUBuffer index = nullptr;
  WGPUIndexFormat index_format = WGPUIndexFormat_Undefined;
  uint32_t elements = 0;
  // Minimum packed prefix across per-vertex streams (constants do not limit
  // the draw). Independent of the core's logical storage bounds.
  uint32_t prefix = UINT32_MAX;
  bool points = false;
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
  size_t v, f, run_bytes;
  bool operator==(const BindKey&) const = default;
};
struct BindKeyHash {
  size_t operator()(const BindKey& k) const {
    return HashWords(std::array{k.v, k.f, k.run_bytes});
  }
};
struct SampledLayout {
  GroupLayout group;
  PipelineLayout ordinary, run, both;
};
struct Program {
  Executable meta;
  Shader vertex, fragment, run, both_vertex, run_fragment;
  bool fragment_runs_allowed = false;
  bool separate_fragment_draws = false;
  bool both_candidate = false;
  GroupLayout ordinary_group, run_group, fragment_group, both_group;
  std::map<uint32_t, SampledLayout> layouts;
  std::unordered_map<PipelineKeyWords, Pipeline, ArrayHash> ordinary;
  PipelineKeyWords last_pipeline_key{};
  WGPURenderPipeline last_pipeline = nullptr;
  struct Variant {
    Pipeline pipeline;
    WGPUFuture future{};
    bool done = false;
  };
  std::map<PipelineKeyWords, std::unique_ptr<Variant>> variants, both_variants;
  WGPURenderPipeline last_both_ordinary = nullptr, last_both_pipeline = nullptr;
  uint64_t last_both_frame = 0;
  std::unordered_map<BindKey, Group, BindKeyHash> ordinary_bindings, run_bindings;
  BindKey last_group_key{};
  WGPUBindGroup last_uniform_group = nullptr;
  std::unordered_map<size_t, Group> fragment_bindings;
  size_t last_fragment_page = 0;
  WGPUBindGroup last_fragment_group = nullptr;
  std::map<std::pair<size_t, uint32_t>, Group> both_bindings;
};
struct DriverBinding {
  std::array<uint32_t, 6> key;
  Buffer buffer;
  Group group;
};
struct Fence {
  WGPUFuture future{};
  bool done = false, ok = false;
  size_t bytes = 0;
  std::vector<Buffer> buffers;
  std::vector<Group> groups;
  size_t texture_bytes = 0;
  std::vector<Texture> textures;
  std::vector<View> views;
};
struct PreparedDraw {
  Program* program = nullptr;
  BoundGeometry geometry;
  RfRaster raster{};
  uint32_t first = 0, count = 0;
  WGPURenderPipeline pipeline = nullptr;
  WGPURenderPipeline variant = nullptr;
  WGPUBindGroup driver = nullptr;
  Group sampled;
  uint32_t sample_mask = 0;
  bool run_candidate = false;
  uint64_t f_version = 0;
  RfBytes fragment{};
};
struct PendingRun {
  PreparedDraw draw;
  uint32_t stride = 0, rows = 0, capacity = 0;
};
struct PendingBoth {
  PreparedDraw draw;
  uint32_t rows = 0, capacity = 0;
};
struct DisplacedBuffer {
  Buffer buffer;
  Group driver;
  size_t bytes;
};

// GL object identity and image content generations have independent lifetimes.
// Use explicit integer members in map keys rather than C struct padding.
using ImageKey = std::array<uint64_t, 8>;
using ImageStorageKey = std::array<uint64_t, 7>;
ImageKey Key(const RfTextureVersion& version) {
  const auto& h = version.texture;
  return {h.kind, h.context_id, h.slot, h.generation, version.image_target,
          version.level, version.storage_generation, version.content_version};
}
ImageStorageKey StorageKey(const ImageKey& version) {
  ImageStorageKey key;
  std::copy_n(version.begin(), key.size(), key.begin());
  return key;
}
bool SameStorage(const ImageKey& a, const ImageKey& b) {
  return std::equal(a.begin(), a.end() - 1, b.begin());
}
struct Image {
  Texture texture;
  uint32_t width = 0, height = 0;
  WGPUTextureFormat format = WGPUTextureFormat_Undefined;
  size_t bytes = 0;
  bool initialized = false;
  View attachment_view;
  uint32_t layer = 0, level = 0;
};
// The resource protocol owns each image independently. Complete level-zero
// renderable cubes can share a physical backing without sharing FBO state.
struct Target {
  Image* color = nullptr;
  Image* auxiliary = nullptr;
  bool opaque = false, has_depth = false, has_stencil = false;
  bool cube_face = false;

  WGPUTextureFormat auxiliary_format() const {
    return auxiliary ? auxiliary->format : WGPUTextureFormat_Undefined;
  }
  bool operator==(const Target&) const = default;
};
using RenderbufferKey = std::array<uint64_t, 5>;
RenderbufferKey Key(const RfHandle& handle, uint64_t storage_generation) {
  return {handle.kind, handle.context_id, handle.slot, handle.generation,
          storage_generation};
}
struct ImageChain {
  std::vector<ImageKey> versions;
  Image image;
  bool dirty = false;
};
using SamplerKey = std::array<uint32_t, 4>;
struct SampleInput {
  std::vector<ImageKey> images;
  SamplerKey parameters;
  uint32_t layers = 0, levels = 0;
};
struct SampleElementKey {
  WGPUTexture texture;
  WGPUSampler sampler;
  bool operator==(const SampleElementKey&) const = default;
};
struct SampledGroup {
  WGPUBindGroupLayout layout;
  std::vector<SampleElementKey> elements;
  Group group;
  bool dirty = false;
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

// Keep the expression order and destination attachment conversion identical to
// BrowserHost's mip reducer. In particular, avoid integer averaging ties.
constexpr char kMipShader[] = R"(
@group(0) @binding(0) var source: texture_2d<f32>;
@vertex fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let points = array<vec2f, 3>(vec2f(-1,-1), vec2f(3,-1), vec2f(-1,3));
  return vec4f(points[index], 0, 1);
}
@fragment fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let origin = vec2i(position.xy) * 2;
  let limit = vec2i(textureDimensions(source)) - vec2i(1);
  return (textureLoad(source, origin, 0)
    + textureLoad(source, min(origin + vec2i(1,0), limit), 0)
    + textureLoad(source, min(origin + vec2i(0,1), limit), 0)
    + textureLoad(source, min(origin + vec2i(1,1), limit), 0)) * 0.25;
}
)";
constexpr char kCopyShader[] = R"(
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var<uniform> parameters: vec4i;
@vertex fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let points = array<vec2f, 3>(vec2f(-1,-1), vec2f(3,-1), vec2f(-1,3));
  return vec4f(points[index], 0, 1);
}
@fragment fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let pixel = textureLoad(source, vec2i(position.xy) + parameters.xy, 0);
  var color = pixel;
  switch parameters.z {
    case 0x1907: { color = vec4f(pixel.rgb, 1); }
    case 0x1906: { color = vec4f(0, 0, 0, pixel.a); }
    case 0x1909: { color = vec4f(pixel.rrr, 1); }
    case 0x190a: { color = vec4f(pixel.rrr, pixel.a); }
    default: {}
  }
  switch parameters.w {
    case 0x8363: { let scale = vec4f(31, 63, 31, 1); return round(color * scale) / scale; }
    case 0x8033: { return round(color * 15) / 15; }
    case 0x8034: { let scale = vec4f(31, 31, 31, 1); return round(color * scale) / scale; }
    default: { return color; }
  }
}
)";
}  // namespace

struct Host::State {
  Device& gpu;
  const RunPolicy policy;
  const bool audit;
  const bool allow_implicit_gradient_draw_runs;
  const bool separate_implicit_gradient_draw_runs;
  bool broken = false;
  Stats stats;
  std::string error;
  Image default_color, default_auxiliary;
  Target default_target, current;
  Encoder encoder;
  Pass pass;
  GroupLayout empty_layout, driver_layout, clear_layout;
  Group empty_group;
  Shader clear_shader;
  PipelineLayout clear_pipeline_layout;
  std::map<std::array<uint32_t, 5>, Pipeline> clear_pipelines;
  std::map<size_t, Group> clear_groups;
  std::unordered_map<uint32_t, Program> programs;
  std::map<ImageKey, Image> images;
  std::map<RenderbufferKey, Image> renderbuffers;
  std::unordered_map<Image*, Target> offscreen_targets;
  // Keep a direct level-zero cube alongside a separately sampled mip chain.
  std::map<std::pair<ImageStorageKey, bool>, ImageChain> image_chains;
  // Promoted cubes have one Dawn ref per face and one for the sampled chain.
  // Only the last owner sends the allocation through fenced retirement.
  std::unordered_map<WGPUTexture, uint32_t> cube_owners;
  std::map<SamplerKey, Sampler> samplers;
  std::unordered_map<WGPUTexture, View> views_2d, views_cube;
  std::list<SampledGroup> sampled_groups;
  std::vector<SampleInput> last_sampled;
  Group previous_sampled_group;
  const Program* previous_sampled_program = nullptr;
  uint32_t previous_sampled_mask = 0;
  std::array<Image, 2> black_textures;
  GroupLayout mip_group_layout, copy_group_layout;
  std::map<WGPUTextureFormat, Pipeline> mip_pipelines, copy_pipelines;
  std::list<DriverBinding> drivers;
  std::unordered_map<std::array<uint32_t, 6>, std::list<DriverBinding>::iterator,
                     ArrayHash> driver_lookup;
  size_t driver_bytes = 0;
  std::list<GeometryEntry> geometry;
  std::unordered_map<GeometryCacheKey, std::list<GeometryEntry>::iterator,
                     GeometryHash> geometry_lookup;
  std::vector<DisplacedBuffer> displaced;
  size_t geometry_bytes = 0;
  // This hint stores only keys and must reacquire live entries on every hit.
  std::array<GeometryKey, 16> hint{};
  size_t hint_count = 0;
  uint32_t previous_array_end = 0;
  std::optional<BoundGeometry> previous_geometry;
  uint32_t previous_mode = 0, previous_first = 0, previous_count = 0;
  Stream vertices, fragments, storage, clears;
  std::vector<Buffer> retiring;
  std::vector<Group> retiring_groups;
  std::vector<Texture> retiring_textures;
  std::vector<View> retiring_views;
  size_t retiring_bytes = 0, outstanding_bytes = 0;
  size_t retiring_texture_bytes = 0, outstanding_texture_bytes = 0;
  size_t outstanding_views = 0;
  std::deque<std::unique_ptr<Fence>> fences;
  WGPURenderPipeline active_pipeline = nullptr;
  WGPUBindGroup active_uniform = nullptr, active_fragment = nullptr,
                active_driver = nullptr, active_sampled = nullptr;
  std::array<uint32_t, 2> offsets{};
  uint32_t fragment_offset = 0;
  std::array<WGPUBuffer, 16> bound_vertices{};
  WGPUBuffer bound_index = nullptr;
  WGPUIndexFormat bound_index_format = WGPUIndexFormat_Undefined;
  std::optional<RfRaster> dynamic_state;
  Program* last_v_program = nullptr;
  Program* last_f_program = nullptr;
  const Program* previous_f_program = nullptr;
  std::vector<uint8_t> fragment_payload;
  uint64_t previous_f_version = 0;
  uint64_t last_f_version = 0;
  uint32_t last_v_len = 0;
  std::array<uint8_t, 32> last_v{};
  Slot last_v_slot{}, last_f_slot{};
  uint32_t frame_draws = 0, prior_draws = 0, short_runs = 0, backoff = 0;
  uint64_t frame_serial = 0;
  uint32_t next_backoff = kFirstRunBackoff;
  uint32_t anchor_rows = 0, retry_run_at = 0;
  std::optional<PreparedDraw> ordinary_template;
  uint32_t pending_range_first = 0;
  uint32_t pending_range_count = 0;
  std::optional<PendingRun> pending;
  std::optional<PendingBoth> pending_both;
  bool both_disabled = false;
  std::unique_ptr<uint8_t[]> slab;
  std::vector<std::unique_ptr<Program::Variant>> retired_variants;

#define RF_COUNT(key, n)         \
  do {                           \
    if (audit) stats.key += (n); \
  } while (false)

  State(Device& d, Config config)
      : gpu(d),
        policy(config.policy),
        audit(config.audit),
        allow_implicit_gradient_draw_runs(
            config.allow_implicit_gradient_draw_runs),
        separate_implicit_gradient_draw_runs(
            config.separate_implicit_gradient_draw_runs) {
    empty_layout = Layout({});
    empty_group = MakeGroup(empty_layout.get(), {});
    auto binding =
        LayoutEntry(0, WGPUShaderStage_Vertex | WGPUShaderStage_Fragment,
                    WGPUBufferBindingType_Uniform, false, 32);
    driver_layout = Layout({&binding, 1});
    if (policy != RunPolicy::kOrdinary)
      slab = std::make_unique_for_overwrite<uint8_t[]>(kPageBytes);
  }
  ~State() {
    // Callback userdata is retained until its future has been serviced.
    pending.reset();
    pending_both.reset();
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
    for (auto* variants : {&p.variants, &p.both_variants}) {
      for (auto& [key, v] : *variants)
        if (!v->done) gpu.Wait(v->future);
    }
  }
  void Release(uint32_t id) {
    const auto it = programs.find(id);
    if (it == programs.end()) return;
    if (last_v_program == &it->second) last_v_program = nullptr;
    if (last_f_program == &it->second) last_f_program = nullptr;
    if (previous_f_program == &it->second) {
      previous_f_program = nullptr;
    }
    if (previous_sampled_program == &it->second) ResetSampledResult();
    for (const auto& [_, layout] : it->second.layouts) {
      if (!layout.group) continue;
      DropSampledGroups([&](const SampledGroup& entry) {
        return entry.layout == layout.group.get();
      });
    }
    for (auto* variants : {&it->second.variants, &it->second.both_variants}) {
      for (auto& [key, v] : *variants)
        if (!v->done) retired_variants.push_back(std::move(v));
    }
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
  void CollectDisplaced() {
    // Called outside draw preparation and internal submissions. An evicted
    // entry still borrowed by an unencoded template stays here even if the
    // uniform arena submits and rewinds. Everything else can enter the next
    // covering fence, including buffers already referenced by the encoder.
    if (displaced.empty()) return;
    const auto borrows = [](const PreparedDraw& d, const DisplacedBuffer& b) {
      if (b.driver) return d.driver == b.driver.get();
      const auto& g = d.geometry;
      const auto end = g.buffers.begin() + g.count;
      return g.index == b.buffer.get() ||
             std::find(g.buffers.begin(), end, b.buffer.get()) != end;
    };
    size_t keep = 0;
    for (size_t i = 0; i < displaced.size(); ++i) {
      auto& b = displaced[i];
      if ((pending && borrows(pending->draw, b)) ||
          (pending_both && borrows(pending_both->draw, b)) ||
          (ordinary_template && borrows(*ordinary_template, b))) {
        if (keep != i) displaced[keep] = std::move(b);
        ++keep;
      } else {
        if (b.driver) retiring_groups.push_back(std::move(b.driver));
        Retire(std::move(b.buffer), b.bytes);
      }
    }
    displaced.resize(keep);
  }
  void ResetSampledResult() {
    previous_sampled_group.reset();
    previous_sampled_program = nullptr;
  }
  template <class F>
  void DropSampledGroups(F predicate) {
    for (auto it = sampled_groups.begin(); it != sampled_groups.end();) {
      if (!predicate(*it)) {
        ++it;
        continue;
      }
      if (active_sampled == it->group.get()) active_sampled = nullptr;
      if (previous_sampled_group.get() == it->group.get()) ResetSampledResult();
      it = sampled_groups.erase(it);
      RF_COUNT(sampled_group_evictions, 1);
    }
  }
  void DropSampledTexture(WGPUTexture key) {
    DropSampledGroups([&](const SampledGroup& entry) {
      return std::any_of(entry.elements.begin(), entry.elements.end(),
                         [&](const auto& item) { return item.texture == key; });
    });
  }
  void InvalidateSampledTexture(WGPUTexture key) {
    if (!views_2d.contains(key) && !views_cube.contains(key)) return;
    for (auto& entry : sampled_groups) {
      if (entry.dirty ||
          std::none_of(entry.elements.begin(), entry.elements.end(),
                       [&](const auto& item) { return item.texture == key; }))
        continue;
      if (active_sampled == entry.group.get()) active_sampled = nullptr;
      if (previous_sampled_group.get() == entry.group.get()) ResetSampledResult();
      entry.dirty = true;
      RF_COUNT(sampled_group_invalidations, 1);
    }
  }
  void RetireView(View view) {
    if (!view) return;
    retiring_views.push_back(std::move(view));
    if (audit) stats.retired_views = outstanding_views + retiring_views.size();
  }
  void ForgetSampledTexture(WGPUTexture key) {
    if (auto view = views_2d.extract(key)) RetireView(std::move(view.mapped()));
    if (auto view = views_cube.extract(key)) RetireView(std::move(view.mapped()));
    DropSampledTexture(key);
  }
  void RetireTexture(Texture texture, size_t bytes) {
    if (!texture) return;
    const auto key = texture.get();
    if (auto owner = cube_owners.find(key); owner != cube_owners.end()) {
      if (--owner->second) return;
      cube_owners.erase(owner);
    }
    ForgetSampledTexture(key);
    retiring_textures.push_back(std::move(texture));
    retiring_texture_bytes += bytes;
    if (audit) {
      stats.live_texture_bytes -= bytes;
      stats.retired_texture_bytes =
          retiring_texture_bytes + outstanding_texture_bytes;
      stats.peak_retired_texture_bytes =
          std::max(stats.peak_retired_texture_bytes, stats.retired_texture_bytes);
    }
  }
  void RetireImage(Image& image) {
    if (!image.texture) return;
    if (current.color == &image || current.auxiliary == &image) {
      EndPass();
      current = {};
    }
    for (auto it = offscreen_targets.begin(); it != offscreen_targets.end();) {
      if (it->second.color == &image || it->second.auxiliary == &image) {
        it = offscreen_targets.erase(it);
        RF_COUNT(offscreen_target_evictions, 1);
      } else {
        ++it;
      }
    }
    if (image.attachment_view) {
      RetireView(std::move(image.attachment_view));
      RF_COUNT(attachment_view_evictions, 1);
    }
    RetireTexture(std::move(image.texture), image.bytes);
  }
  void Reap(bool wait = false, bool completed = false) {
    size_t covered = 0;
    const bool lost = gpu.Lost();
    for (size_t i = 0; i < fences.size(); ++i) {
      auto& f = *fences[i];
      if (!f.done && !gpu.Wait(f.future, wait ? UINT64_MAX : 0)) break;
      if (f.ok || lost || completed) covered = i + 1;
    }
    while (covered--) {
      outstanding_bytes -= fences.front()->bytes;
      outstanding_texture_bytes -= fences.front()->texture_bytes;
      outstanding_views -= fences.front()->views.size();
      fences.pop_front();
    }
    if (audit) {
      stats.retired_bytes = outstanding_bytes + retiring_bytes;
      stats.retired_texture_bytes =
          outstanding_texture_bytes + retiring_texture_bytes;
      stats.retired_views = outstanding_views + retiring_views.size();
    }
    std::erase_if(retired_variants,
                  [&](auto& v) { return v->done || gpu.Wait(v->future, 0); });
  }
  void Submit() {
    if (encoder) {
      Commands cmd(gpu.procs().commandEncoderFinish(encoder.get(), nullptr));
      auto raw = cmd.get();
      gpu.procs().queueSubmit(gpu.queue(), 1, &raw);
      encoder.reset();
      RF_COUNT(submissions, 1);
    } else if (retiring.empty() && retiring_textures.empty() &&
               retiring_views.empty()) {
      return;
    }
    // FIFO submit order lets a later success cover earlier retirements.
    auto f = std::make_unique<Fence>();
    f->bytes = std::exchange(retiring_bytes, 0);
    f->buffers.swap(retiring);
    f->groups.swap(retiring_groups);
    f->texture_bytes = std::exchange(retiring_texture_bytes, 0);
    f->textures.swap(retiring_textures);
    f->views.swap(retiring_views);
    outstanding_bytes += f->bytes;
    outstanding_texture_bytes += f->texture_bytes;
    outstanding_views += f->views.size();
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
      Reap(true, true);
      if (fences.size() > 8)
        throw std::runtime_error("Dawn retirement budget could not be fenced");
    }
  }
  void EndPass() {
    FlushRange();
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

  Target& DefaultTarget(const RfTarget& t) {
    if (default_target.color && t.width == default_color.width &&
        t.height == default_color.height &&
        bool(t.has_depth) == default_target.has_depth &&
        bool(t.has_stencil) == default_target.has_stencil &&
        bool(t.opaque) == default_target.opaque)
      return default_target;
    RetireImage(default_color);
    RetireImage(default_auxiliary);
    default_color =
        MakeImage(t.width, t.height, WGPUTextureFormat_RGBA8Unorm, 1, 1,
                  WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc |
                      WGPUTextureUsage_TextureBinding);
    Image* auxiliary = nullptr;
    if (t.has_depth || t.has_stencil) {
      // Preserve the existing Node default depth backing format.
      default_auxiliary =
          MakeImage(t.width, t.height,
                    t.has_depth ? kDepthFormat : WGPUTextureFormat_Stencil8, 1,
                    1, WGPUTextureUsage_RenderAttachment);
      auxiliary = &default_auxiliary;
    }
    default_target = {&default_color, auxiliary, bool(t.opaque),
                      bool(t.has_depth), bool(t.has_stencil), false};
    return default_target;
  }
  Image& ResolveRenderbuffer(const RfRenderbufferAttachment& attachment,
                             uint32_t w, uint32_t h) {
    const auto key = Key(attachment.renderbuffer, attachment.storage_generation);
    if (auto it = renderbuffers.find(key); it != renderbuffers.end())
      return it->second;
    auto usage = WGPUTextureUsage_RenderAttachment;
    WGPUTextureFormat format;
    switch (attachment.format) {
      case kGlDepth16:
        format = WGPUTextureFormat_Depth24Plus;
        break;
      case kGlStencil8:
        format = WGPUTextureFormat_Stencil8;
        break;
      case kGlDepthStencil:
        format = kDepthFormat;
        break;
      default:
        format = attachment.format == kGlSrgb8Alpha8
                     ? WGPUTextureFormat_RGBA8UnormSrgb
                     : WGPUTextureFormat_RGBA8Unorm;
        usage |= WGPUTextureUsage_CopySrc | WGPUTextureUsage_TextureBinding;
    }
    RF_COUNT(renderbuffer_allocations, 1);
    return renderbuffers.emplace(key, MakeImage(w, h, format, 1, 1, usage))
        .first->second;
  }
  const Target& OffscreenTarget(const RfTarget& t) {
    const bool texture = t.color.texture.kind != 0;
    auto& color = texture
                      ? images.at(Key(t.color))
                      : ResolveRenderbuffer(t.color_renderbuffer, t.width,
                                            t.height);
    auto* auxiliary =
        t.depth_stencil.renderbuffer.kind
            ? &ResolveRenderbuffer(t.depth_stencil, t.width, t.height)
            : nullptr;
    if (color.width != t.width || color.height != t.height ||
        (auxiliary &&
         (auxiliary->width != t.width || auxiliary->height != t.height)))
      throw std::runtime_error("native target and attachment dimensions disagree");
    const bool cube_face = texture && t.color.image_target >= 0x8515 &&
                           t.color.image_target <= 0x851a;
    Target value{&color, auxiliary, bool(t.opaque), bool(t.has_depth),
                 bool(t.has_stencil), cube_face};
    auto [it, inserted] = offscreen_targets.try_emplace(&color, value);
    if (inserted) {
      RF_COUNT(offscreen_target_allocations, 1);
    } else if (it->second == value) {
      RF_COUNT(offscreen_target_hits, 1);
    } else {
      it->second = value;
      RF_COUNT(offscreen_target_evictions, 1);
      RF_COUNT(offscreen_target_allocations, 1);
    }
    return it->second;
  }
  void EnsureTarget(const RfTarget& t) {
    const auto& next = t.is_default ? DefaultTarget(t) : OffscreenTarget(t);
    if (current == next) return;
    EndPass();
    current = next;
  }
  WGPUTextureView AttachmentView(Image& image) {
    if (!image.attachment_view) {
      auto d = WGPU_TEXTURE_VIEW_DESCRIPTOR_INIT;
      d.dimension = WGPUTextureViewDimension_2D;
      d.baseArrayLayer = image.layer;
      d.baseMipLevel = image.level;
      d.arrayLayerCount = d.mipLevelCount = 1;
      image.attachment_view.reset(
          gpu.procs().textureCreateView(image.texture.get(), &d));
      RF_COUNT(attachment_view_allocations, 1);
      RF_COUNT(texture_views, 1);
    } else {
      RF_COUNT(attachment_view_hits, 1);
    }
    return image.attachment_view.get();
  }
  void BeginPass(std::optional<WGPUColor> clear_color = {},
                 std::optional<float> clear_depth = {},
                 std::optional<uint32_t> clear_stencil = {}) {
    if (pass && !clear_color && !clear_depth && !clear_stencil) return;
    EndPass();
    auto color = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    auto& image = *current.color;
    color.view = AttachmentView(image);
    if (!image.initialized && !clear_color)
      clear_color = WGPUColor{0, 0, 0, current.opaque ? 1.0 : 0.0};
    color.loadOp = clear_color ? WGPULoadOp_Clear : WGPULoadOp_Load;
    color.storeOp = WGPUStoreOp_Store;
    if (clear_color) color.clearValue = *clear_color;
    image.initialized = true;
    auto depth_stencil = WGPU_RENDER_PASS_DEPTH_STENCIL_ATTACHMENT_INIT;
    if (auto* auxiliary = current.auxiliary) {
      depth_stencil.view = AttachmentView(*auxiliary);
      if (auxiliary->format != WGPUTextureFormat_Stencil8) {
        if (!auxiliary->initialized && !clear_depth) clear_depth = 1.0f;
        depth_stencil.depthLoadOp =
            clear_depth ? WGPULoadOp_Clear : WGPULoadOp_Load;
        depth_stencil.depthStoreOp = WGPUStoreOp_Store;
        if (clear_depth) depth_stencil.depthClearValue = *clear_depth;
      }
      if (auxiliary->format != WGPUTextureFormat_Depth24Plus) {
        if (!auxiliary->initialized && !clear_stencil) clear_stencil = 0;
        depth_stencil.stencilLoadOp =
            clear_stencil ? WGPULoadOp_Clear : WGPULoadOp_Load;
        depth_stencil.stencilStoreOp = WGPUStoreOp_Store;
        if (clear_stencil) depth_stencil.stencilClearValue = *clear_stencil;
      }
      auxiliary->initialized = true;
    }
    auto d = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
    d.colorAttachmentCount = 1;
    d.colorAttachments = &color;
    if (current.auxiliary) d.depthStencilAttachment = &depth_stencil;
    pass.reset(gpu.procs().commandEncoderBeginRenderPass(EncoderForWork(), &d));
    RF_COUNT(passes, 1);
    if (current.color != &default_color) RF_COUNT(offscreen_passes, 1);
    active_pipeline = nullptr;
    active_uniform = active_fragment = active_driver = nullptr;
    active_sampled = nullptr;
    bound_vertices.fill(nullptr);
    bound_index = nullptr;
    bound_index_format = WGPUIndexFormat_Undefined;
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

  static size_t TexelBytes(WGPUTextureFormat format) {
    if (format == WGPUTextureFormat_RGBA32Float) return 16;
    if (format == kDepthFormat) return 5;  // Logical depth + stencil estimate.
    if (format == WGPUTextureFormat_Stencil8) return 1;
    return 4;
  }
  Image MakeImage(uint32_t w, uint32_t h, WGPUTextureFormat format,
                  uint32_t layers = 1, uint32_t levels = 1,
                  WGPUTextureUsage usage = WGPUTextureUsage_TextureBinding |
                                           WGPUTextureUsage_RenderAttachment |
                                           WGPUTextureUsage_CopySrc |
                                           WGPUTextureUsage_CopyDst) {
    auto desc = WGPU_TEXTURE_DESCRIPTOR_INIT;
    desc.size = {std::max(1u, w), std::max(1u, h), layers};
    desc.format = format;
    desc.mipLevelCount = levels;
    desc.usage = usage;
    Texture texture(gpu.procs().deviceCreateTexture(gpu.device(), &desc));
    if (!texture) throw std::runtime_error("Dawn texture allocation returned null");
    size_t bytes = 0;
    for (uint32_t level = 0; level < levels; ++level)
      bytes += size_t(std::max(1u, w >> level)) * std::max(1u, h >> level);
    bytes *= layers * TexelBytes(format);
    RF_COUNT(texture_allocations, 1);
    RF_COUNT(live_texture_bytes, bytes);
    if (audit)
      stats.peak_texture_bytes =
          std::max(stats.peak_texture_bytes,
                   stats.live_texture_bytes + stats.retired_texture_bytes);
    return {std::move(texture), w, h, format, bytes, false, {}};
  }
  View MakeView(WGPUTexture texture,
                WGPUTextureViewDimension dimension = WGPUTextureViewDimension_Undefined) {
    auto d = WGPU_TEXTURE_VIEW_DESCRIPTOR_INIT;
    d.dimension = dimension;
    RF_COUNT(texture_views, 1);
    return View(gpu.procs().textureCreateView(texture, &d));
  }
  void UploadTexture(Image& image, RfBytes rgba, uint32_t w,
                     uint32_t h, uint32_t x = 0, uint32_t y = 0) {
    if (!w || !h) return;
    const size_t row = size_t(w) * TexelBytes(image.format);
    if (!rgba.data || rgba.len != row * h)
      throw std::runtime_error("native texture upload size mismatch");
    const size_t pitch = Align(row, 256);
    const size_t bytes = pitch * h;
    auto staging = MakeBuffer(bytes, WGPUBufferUsage_CopyDst |
                                         WGPUBufferUsage_CopySrc);
    if (pitch == row) {
      Write(staging.get(), 0, rgba.data, bytes);
    } else {
      std::vector<uint8_t> aligned(bytes);
      for (uint32_t i = 0; i < h; ++i)
        std::memcpy(aligned.data() + i * pitch, rgba.data + i * row, row);
      Write(staging.get(), 0, aligned.data(), aligned.size());
    }
    EndPass();
    auto source = WGPU_TEXEL_COPY_BUFFER_INFO_INIT;
    source.buffer = staging.get();
    source.layout.bytesPerRow = pitch;
    source.layout.rowsPerImage = h;
    auto dest = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    dest.texture = image.texture.get();
    dest.mipLevel = image.level;
    dest.origin = {x, y, image.layer};
    const WGPUExtent3D extent{w, h, 1};
    gpu.procs().commandEncoderCopyBufferToTexture(EncoderForWork(), &source,
                                                  &dest, &extent);
    Retire(std::move(staging), bytes);
    image.initialized = true;
    RF_COUNT(copies, 1);
    RF_COUNT(texture_upload_bytes, rgba.len);
  }
  void CopyImage(const Image& source, Image& dest) {
    CopyImage(source, dest, dest.level, dest.layer);
  }
  void CopyImage(const Image& source, Image& dest, uint32_t level,
                 uint32_t layer) {
    if (!source.width || !source.height) return;
    EndPass();
    auto from = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    from.texture = source.texture.get();
    from.mipLevel = source.level;
    from.origin = {0, 0, source.layer};
    auto to = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    to.texture = dest.texture.get();
    to.mipLevel = level;
    to.origin = {0, 0, layer};
    const WGPUExtent3D extent{source.width, source.height, 1};
    gpu.procs().commandEncoderCopyTextureToTexture(EncoderForWork(), &from, &to,
                                                  &extent);
    dest.initialized = true;
    RF_COUNT(copies, 1);
    RF_COUNT(texture_to_texture_copies, 1);
  }
  WGPURenderPipeline TexturePassPipeline(WGPUTextureFormat format, bool copy) {
    auto& pipelines = copy ? copy_pipelines : mip_pipelines;
    if (auto it = pipelines.find(format); it != pipelines.end())
      return it->second.get();
    auto& group_layout = copy ? copy_group_layout : mip_group_layout;
    if (!group_layout) {
      std::array entries = {
          WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT,
          LayoutEntry(1, WGPUShaderStage_Fragment,
                      WGPUBufferBindingType_Uniform, false, 16)};
      auto& source = entries[0];
      source.visibility = WGPUShaderStage_Fragment;
      source.texture.sampleType = WGPUTextureSampleType_UnfilterableFloat;
      source.texture.viewDimension = WGPUTextureViewDimension_2D;
      group_layout = Layout({entries.data(), copy ? 2u : 1u});
    }
    const auto raw = group_layout.get();
    auto layout = MakePipelineLayout({&raw, 1});
    auto shader = MakeShader(copy ? kCopyShader : kMipShader);
    auto color = WGPU_COLOR_TARGET_STATE_INIT;
    color.format = format;
    auto fragment = WGPU_FRAGMENT_STATE_INIT;
    fragment.module = shader.get();
    fragment.entryPoint = Text("fragment");
    fragment.targetCount = 1;
    fragment.targets = &color;
    auto desc = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    desc.layout = layout.get();
    desc.vertex.module = shader.get();
    desc.vertex.entryPoint = Text("vertex");
    desc.fragment = &fragment;
    RF_COUNT(pipelines, 1);
    return pipelines
        .emplace(format,
                 Pipeline(gpu.procs().deviceCreateRenderPipeline(gpu.device(),
                                                                 &desc)))
        .first->second.get();
  }
  Pass TexturePass(WGPUTextureView view, bool preserve, double alpha = 0.0) {
    EndPass();
    auto color = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    color.view = view;
    color.loadOp = preserve ? WGPULoadOp_Load : WGPULoadOp_Clear;
    color.storeOp = WGPUStoreOp_Store;
    color.clearValue.a = alpha;
    auto desc = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
    desc.colorAttachmentCount = 1;
    desc.colorAttachments = &color;
    RF_COUNT(passes, 1);
    return Pass(gpu.procs().commandEncoderBeginRenderPass(EncoderForWork(),
                                                         &desc));
  }
  void GenerateMip(Image& source, Image& dest) {
    auto pipeline = TexturePassPipeline(dest.format, false);
    auto entry = WGPU_BIND_GROUP_ENTRY_INIT;
    entry.textureView = AttachmentView(source);
    auto group = MakeGroup(mip_group_layout.get(), {&entry, 1});
    auto pass = TexturePass(AttachmentView(dest), false);
    gpu.procs().renderPassEncoderSetPipeline(pass.get(), pipeline);
    gpu.procs().renderPassEncoderSetBindGroup(pass.get(), 0, group.get(), 0,
                                             nullptr);
    gpu.procs().renderPassEncoderDraw(pass.get(), 3, 1, 0, 0);
    gpu.procs().renderPassEncoderEnd(pass.get());
    dest.initialized = true;
    RF_COUNT(mip_generated_bytes, dest.bytes);
  }
  void CopyFramebuffer(const RfResourceOp& op, Image& dest, bool preserve) {
    if (!dest.width || !dest.height) return;
    RF_COUNT(framebuffer_copy_ops, 1);
    const int64_t left = std::max(0, op.source_x);
    const int64_t bottom = std::max(0, op.source_y);
    const int64_t w =
        std::min<int64_t>(op.source.width, int64_t(op.source_x) + op.width) -
        left;
    const int64_t h =
        std::min<int64_t>(op.source.height, int64_t(op.source_y) + op.height) -
        bottom;
    const bool intersects = w > 0 && h > 0;
    if (!intersects && preserve) return;
    if (intersects) {
      EnsureTarget(op.source);
      if (!current.color->initialized) BeginPass();
    }
    const bool opaque = op.format == 0x1907 || op.format == 0x1909;
    auto pass = TexturePass(AttachmentView(dest), preserve && dest.initialized,
                            opaque ? 1.0 : 0.0);
    if (intersects) {
      auto pipeline = TexturePassPipeline(dest.format, true);
      const int64_t x = op.x + left - op.source_x;
      const int64_t y = op.y + bottom - op.source_y;
      const int32_t params[] = {int32_t(left - x), int32_t(bottom - y),
                                int32_t(op.format), int32_t(op.type)};
      auto buffer =
          MakeBuffer(sizeof(params), WGPUBufferUsage_Uniform |
                                         WGPUBufferUsage_CopyDst);
      Write(buffer.get(), 0, params, sizeof(params));
      std::array entries = {WGPU_BIND_GROUP_ENTRY_INIT,
                            GroupEntry(1, buffer.get(), sizeof(params))};
      entries[0].textureView = AttachmentView(*current.color);
      auto group = MakeGroup(copy_group_layout.get(), entries);
      gpu.procs().renderPassEncoderSetPipeline(pass.get(), pipeline);
      gpu.procs().renderPassEncoderSetScissorRect(pass.get(), x, y, w, h);
      gpu.procs().renderPassEncoderSetBindGroup(pass.get(), 0, group.get(), 0,
                                               nullptr);
      gpu.procs().renderPassEncoderDraw(pass.get(), 3, 1, 0, 0);
      Retire(std::move(buffer), sizeof(params));
      RF_COUNT(copies, 1);
    }
    gpu.procs().renderPassEncoderEnd(pass.get());
    dest.initialized = true;
  }
  void DropChainsFor(const ImageKey& key) {
    for (auto it = image_chains.begin(); it != image_chains.end();) {
      const auto& versions = it->second.versions;
      if (std::none_of(versions.begin(), versions.end(), [&](const auto& image) {
            return SameStorage(image, key);
          })) {
        ++it;
        continue;
      }
      DropChain(it->second, it->first.second);
      RF_COUNT(sampled_chain_evictions, 1);
      it = image_chains.erase(it);
    }
  }
  void DropChain(ImageChain& chain, bool direct) {
    if (direct) ForgetSampledTexture(chain.image.texture.get());
    RetireTexture(std::move(chain.image.texture), chain.image.bytes);
  }
  void InvalidateChainsFor(const ImageKey& previous) {
    for (auto& [key, chain] : image_chains) {
      if (chain.dirty ||
          std::find(chain.versions.begin(), chain.versions.end(), previous) ==
              chain.versions.end())
        continue;
      chain.dirty = true;
      if (!key.second) InvalidateSampledTexture(chain.image.texture.get());
      RF_COUNT(sampled_chain_invalidations, 1);
    }
  }
  void AdvanceImage(std::map<ImageKey, Image>::iterator existing,
                    const ImageKey& version) {
    // The image keeps its address, attachment view, and FBO lifetime.
    auto image = images.extract(existing);
    image.key() = version;
    images.insert(std::move(image));
  }
  void DropImage(std::map<ImageKey, Image>::iterator it) {
    DropChainsFor(it->first);
    RetireImage(it->second);
    images.erase(it);
  }
  void PutImage(const ImageKey& version, Image image) {
    auto first = version;
    first[6] = first[7] = 0;
    auto it = images.lower_bound(first);
    while (it != images.end() &&
           std::equal(first.begin(), first.begin() + 6, it->first.begin())) {
      auto previous = it++;
      DropImage(previous);
    }
    images.emplace(version, std::move(image));
  }
  RfStatus Resource(const RfResourceOp& op) {
    Break();
    // A texture write does not alter unrelated sampled bindings or break an
    // open pass on the same concrete attachment.
    if (op.kind != RF_WRITE_TEXTURE) ResetSampledResult();
    const auto version = Key(op.version);
    const auto previous = Key(op.previous);
    switch (op.kind) {
      case RF_DEFINE_TEXTURE: {
        const auto format = op.texel_format == RF_FLOAT32
                                ? WGPUTextureFormat_RGBA32Float
                            : op.texel_format == RF_SRGB8
                                ? WGPUTextureFormat_RGBA8UnormSrgb
                                : WGPUTextureFormat_RGBA8Unorm;
        auto image = MakeImage(op.texture_width, op.texture_height, format);
        UploadTexture(image, op.data, image.width, image.height);
        PutImage(version, std::move(image));
        return RF_OK;
      }
      case RF_UPDATE_TEXTURE: {
        auto existing = images.find(previous);
        if (existing != images.end() && SameStorage(previous, version) &&
            cube_owners.contains(existing->second.texture.get())) {
          InvalidateChainsFor(previous);
          UploadTexture(existing->second, op.data, op.width, op.height, op.x,
                        op.y);
          AdvanceImage(existing, version);
          return RF_OK;
        }
        const auto& parent = images.at(previous);
        auto image = MakeImage(parent.width, parent.height, parent.format);
        CopyImage(parent, image);
        UploadTexture(image, op.data, op.width, op.height, op.x, op.y);
        PutImage(version, std::move(image));
        return RF_OK;
      }
      case RF_GENERATE_TEXTURE_MIP: {
        auto& source = images.at(previous);
        auto image =
            MakeImage(op.texture_width, op.texture_height, source.format);
        GenerateMip(source, image);
        PutImage(version, std::move(image));
        return RF_OK;
      }
      case RF_COPY_TEXTURE: {
        auto existing = images.find(previous);
        if (existing != images.end() && SameStorage(previous, version) &&
            cube_owners.contains(existing->second.texture.get())) {
          InvalidateChainsFor(previous);
          CopyFramebuffer(op, existing->second, true);
          AdvanceImage(existing, version);
          return RF_OK;
        }
        const Image* parent =
            op.previous.texture.kind ? &images.at(previous) : nullptr;
        auto image = MakeImage(op.texture_width, op.texture_height,
                               parent ? parent->format
                                      : WGPUTextureFormat_RGBA8Unorm);
        if (parent) CopyImage(*parent, image);
        CopyFramebuffer(op, image, parent != nullptr);
        PutImage(version, std::move(image));
        return RF_OK;
      }
      case RF_WRITE_TEXTURE: {
        const auto existing = images.find(previous);
        if (existing == images.end() || images.contains(version) ||
            !SameStorage(previous, version))
          return RF_INVALID_ABI;
        InvalidateChainsFor(previous);
        if (!cube_owners.contains(existing->second.texture.get()))
          InvalidateSampledTexture(existing->second.texture.get());
        AdvanceImage(existing, version);
        RF_COUNT(offscreen_writes, 1);
        return RF_OK;
      }
      case RF_RETIRE_TEXTURE:
        if (auto it = images.find(version); it != images.end()) DropImage(it);
        return RF_OK;
      case RF_RETIRE_RENDERBUFFER: {
        auto key = Key(op.version.texture, op.version.storage_generation);
        if (auto it = renderbuffers.find(key); it != renderbuffers.end()) {
          RetireImage(it->second);
          renderbuffers.erase(it);
          RF_COUNT(renderbuffer_retirements, 1);
        }
        return RF_OK;
      }
      default:
        return RF_INVALID_ABI;
    }
  }

  WGPUSampler ResolveSampler(const SamplerKey& key) {
    if (auto it = samplers.find(key); it != samplers.end())
      return it->second.get();
    const auto wrap = [](uint32_t mode) {
      if (mode == 0x2901) return WGPUAddressMode_Repeat;
      if (mode == 0x8370) return WGPUAddressMode_MirrorRepeat;
      return WGPUAddressMode_ClampToEdge;
    };
    const auto [min, mag, wrap_s, wrap_t] = key;
    auto d = WGPU_SAMPLER_DESCRIPTOR_INIT;
    d.minFilter = min == 0x2601 || min == 0x2701 || min == 0x2703
                      ? WGPUFilterMode_Linear
                      : WGPUFilterMode_Nearest;
    d.magFilter =
        mag == 0x2601 ? WGPUFilterMode_Linear : WGPUFilterMode_Nearest;
    d.mipmapFilter = min == 0x2702 || min == 0x2703
                         ? WGPUMipmapFilterMode_Linear
                         : WGPUMipmapFilterMode_Nearest;
    d.addressModeU = wrap(wrap_s);
    d.addressModeV = wrap(wrap_t);
    RF_COUNT(sampler_allocations, 1);
    return samplers
        .emplace(key, Sampler(gpu.procs().deviceCreateSampler(gpu.device(), &d)))
        .first->second.get();
  }
  const Image& ResolveSampleImage(const SampleInput& sample) {
    if (sample.images.empty()) {
      auto& black = black_textures[sample.layers == 6 ? 1 : 0];
      if (!black.texture) {
        black = MakeImage(1, 1, WGPUTextureFormat_RGBA8Unorm, sample.layers);
        constexpr std::array<uint8_t, 4> rgba{0, 0, 0, 255};
        for (uint32_t layer = 0; layer < sample.layers; ++layer) {
          black.layer = layer;
          UploadTexture(black, {rgba.data(), rgba.size()}, 1, 1);
        }
        black.layer = 0;
      }
      return black;
    }
    const auto& first_key = sample.images.front();
    const auto& first = images.at(first_key);
    if (sample.layers == 1 && sample.levels == 1) return first;
    const bool direct = sample.layers == 6 && sample.levels == 1 &&
                        first.width == first.height && first.width != 0 &&
                        (first.format == WGPUTextureFormat_RGBA8Unorm ||
                         first.format == WGPUTextureFormat_RGBA8UnormSrgb);
    const auto key = std::pair(StorageKey(first_key), direct);
    const auto cached = image_chains.find(key);
    const auto copy = [&](Image& to, size_t i) {
      const auto level = uint32_t(i / sample.layers);
      const auto layer = uint32_t(i % sample.layers);
      auto& image = images.at(sample.images[i]);
      if (image.width != std::max(1u, first.width >> level) ||
          image.height != std::max(1u, first.height >> level) ||
          image.format != first.format)
        throw std::runtime_error("invalid native sampled texture dimensions");
      if (image.texture.get() == to.texture.get() && image.layer == layer &&
          image.level == level)
        return;
      CopyImage(image, to, level, layer);
      if (direct) {
        const auto backing = to.texture.get();
        auto owner = cube_owners.try_emplace(backing, 1).first;
        gpu.procs().textureAddRef(backing);
        ++owner->second;
        if (image.attachment_view) {
          RetireView(std::move(image.attachment_view));
          RF_COUNT(attachment_view_evictions, 1);
        }
        RetireTexture(std::move(image.texture), image.bytes);
        image.texture.reset(backing);
        image.bytes = to.bytes;
        image.layer = layer;
        image.level = level;
      }
    };
    if (cached != image_chains.end()) {
      auto& chain = cached->second;
      if (!chain.dirty && chain.versions == sample.images) {
        RF_COUNT(sampled_chain_hits, 1);
        return chain.image;
      }
      if (std::equal(chain.versions.begin(), chain.versions.end(),
                     sample.images.begin(), sample.images.end(), SameStorage)) {
        // This is the same physical view. Earlier passes (including those in
        // this encoder) sampled before the ordered copies below. Refresh only
        // layers/levels whose exact GL content version changed.
        for (size_t i = 0; i < sample.images.size(); ++i)
          if (chain.versions[i] != sample.images[i]) copy(chain.image, i);
        chain.versions = sample.images;
        chain.dirty = false;
        RF_COUNT(sampled_chain_refreshes, 1);
        return chain.image;
      }
      DropChain(chain, direct);
      image_chains.erase(cached);
      RF_COUNT(sampled_chain_evictions, 1);
    }
    auto texture = MakeImage(first.width, first.height, first.format,
                             sample.layers, sample.levels);
    for (size_t i = 0; i < sample.images.size(); ++i) copy(texture, i);
    RF_COUNT(sampled_chain_allocations, 1);
    return image_chains
        .emplace(key, ImageChain{sample.images, std::move(texture)})
        .first->second.image;
  }
  WGPUTextureView SampledView(WGPUTexture texture, bool cube) {
    auto& cache = cube ? views_cube : views_2d;
    if (auto found = cache.find(texture); found != cache.end())
      return found->second.get();
    if (cube) {
      RF_COUNT(sampled_cube_views, 1);
    } else {
      RF_COUNT(sampled_2d_views, 1);
    }
    return cache
        .emplace(texture, MakeView(texture, cube ? WGPUTextureViewDimension_Cube
                                                 : WGPUTextureViewDimension_2D))
        .first->second.get();
  }
  SampledLayout& Resources(Program& p, uint32_t unfilterable) {
    auto [it, created] = p.layouts.try_emplace(unfilterable);
    auto& resources = it->second;
    if (created && !p.meta.sampled.empty()) {
      std::vector<WGPUBindGroupLayoutEntry> entries;
      entries.reserve(2 * p.meta.sampled.size());
      for (size_t i = 0; i < p.meta.sampled.size(); ++i) {
        const auto& reflect = p.meta.sampled[i];
        auto smp = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
        smp.binding = reflect.sampler_binding;
        smp.visibility = WGPUShaderStage_Vertex | WGPUShaderStage_Fragment;
        const bool is_float = (unfilterable & (1u << i)) != 0;
        smp.sampler.type = is_float ? WGPUSamplerBindingType_NonFiltering
                                    : WGPUSamplerBindingType_Filtering;
        auto tex = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
        tex.binding = reflect.texture_binding;
        tex.visibility = smp.visibility;
        tex.texture.sampleType = is_float ? WGPUTextureSampleType_UnfilterableFloat
                                          : WGPUTextureSampleType_Float;
        tex.texture.viewDimension = reflect.type == 0x8b60
                                        ? WGPUTextureViewDimension_Cube
                                        : WGPUTextureViewDimension_2D;
        entries.push_back(smp);
        entries.push_back(tex);
      }
      resources.group = Layout(entries);
    }
    auto pipeline_layout = [&](const GroupLayout& uniform, bool both) {
      const WGPUBindGroupLayout layouts[] = {
          uniform.get(),
          resources.group ? resources.group.get() : empty_layout.get(),
          driver_layout.get(), p.fragment_group.get()};
      return MakePipelineLayout({layouts, p.fragment_group && !both ? 4u : 3u});
    };
    if (created) {
      resources.ordinary = pipeline_layout(p.ordinary_group, false);
      if (p.run_group) resources.run = pipeline_layout(p.run_group, false);
    }
    if (p.both_group && !resources.both)
      resources.both = pipeline_layout(p.both_group, true);
    return resources;
  }
  void CaptureSamples(const RfDrawPlan& draw) {
    if (draw.sampled_previous) return;
    ResetSampledResult();
    last_sampled.resize(draw.sampled_count);
    for (size_t i = 0; i < draw.sampled_count; ++i) {
      const auto& in = draw.sampled[i];
      auto& out = last_sampled[i];
      out.layers = in.cube ? 6 : 1;
      out.levels = in.levels;
      out.parameters = {in.min_filter, in.mag_filter, in.wrap_s, in.wrap_t};
      if (in.image_count != size_t(out.layers) * out.levels ||
          out.levels > 32)
        throw std::runtime_error("invalid native sampled texture chain");
      out.images.clear();
      out.images.reserve(in.image_count);
      for (size_t j = 0; j < in.image_count; ++j)
        out.images.push_back(Key(in.images[j]));
    }
  }
  void RememberSampled(const Program& p, uint32_t mask, WGPUBindGroup group) {
    gpu.procs().bindGroupAddRef(group);
    previous_sampled_group.reset(group);
    previous_sampled_program = &p;
    previous_sampled_mask = mask;
  }
  std::pair<WGPUBindGroup, uint32_t> ResolveSamples(Program& p) {
    if (last_sampled.size() != p.meta.sampled.size())
      throw std::runtime_error("native sampler reflection and draw disagree");
    if (last_sampled.empty()) return {empty_group.get(), 0};
    if (previous_sampled_program == &p && previous_sampled_group) {
      RF_COUNT(sampled_group_last_hits, 1);
      return {previous_sampled_group.get(), previous_sampled_mask};
    }
    // WebGL compiler limits active sampled textures to 8; leave room for
    // future layouts without adding per-draw allocation.
    std::array<SampleElementKey, 32> resolved;
    uint32_t unfilterable = 0;
    for (size_t i = 0; i < last_sampled.size(); ++i) {
      const auto& binding = last_sampled[i];
      if ((binding.layers == 6) != (p.meta.sampled[i].type == 0x8b60))
        throw std::runtime_error("native sampler texture dimension mismatch");
      const auto& image = ResolveSampleImage(binding);
      if (image.format == WGPUTextureFormat_RGBA32Float &&
          !gpu.float32_filterable())
        unfilterable |= 1u << i;
      resolved[i] = {image.texture.get(), ResolveSampler(binding.parameters)};
    }
    const auto layout = Resources(p, unfilterable).group.get();
    const auto end = resolved.begin() + last_sampled.size();
    const auto matches = [&](const SampledGroup& entry) {
      return entry.layout == layout &&
             std::equal(resolved.begin(), end, entry.elements.begin(),
                        entry.elements.end());
    };
    auto found = std::find_if(sampled_groups.begin(), sampled_groups.end(),
                              matches);
    if (found == sampled_groups.end()) {
      std::array<WGPUBindGroupEntry, 64> entries;
      for (size_t i = 0; i < last_sampled.size(); ++i) {
        const auto& reflect = p.meta.sampled[i];
        auto sampler = WGPU_BIND_GROUP_ENTRY_INIT;
        sampler.binding = reflect.sampler_binding;
        sampler.sampler = resolved[i].sampler;
        auto texture = WGPU_BIND_GROUP_ENTRY_INIT;
        texture.binding = reflect.texture_binding;
        texture.textureView =
            SampledView(resolved[i].texture, reflect.type == 0x8b60);
        entries[i * 2] = sampler;
        entries[i * 2 + 1] = texture;
      }
      if (sampled_groups.size() == kSampledGroupCapacity) {
        const auto evicted = sampled_groups.back().group.get();
        if (active_sampled == evicted) active_sampled = nullptr;
        sampled_groups.pop_back();
        RF_COUNT(sampled_group_evictions, 1);
      }
      sampled_groups.push_front(
          {layout, {resolved.begin(), end},
           MakeGroup(layout, {entries.data(), 2 * last_sampled.size()})});
      RF_COUNT(sampled_group_allocations, 1);
    } else {
      // Match only after resolving every image version and encoding any
      // pending refresh. The physical view/group descriptor is unchanged.
      if (found->dirty) {
        found->dirty = false;
        RF_COUNT(sampled_group_refreshes, 1);
      }
      if (found == sampled_groups.begin()) {
        RF_COUNT(sampled_group_last_hits, 1);
      } else {
        RF_COUNT(sampled_group_lru_hits, 1);
        sampled_groups.splice(sampled_groups.begin(), sampled_groups, found);
      }
    }
    const auto group = sampled_groups.front().group.get();
    RememberSampled(p, unfilterable, group);
    return {group, unfilterable};
  }

  void Install(uint32_t id, Executable executable) {
    Program p;
    p.meta = std::move(executable);
    const auto uses_gradients = p.meta.fragment_uses_implicit_gradients;
    p.fragment_runs_allowed =
        uses_gradients &&
        (!*uses_gradients || allow_implicit_gradient_draw_runs);
    p.separate_fragment_draws = p.fragment_runs_allowed && *uses_gradients &&
                                separate_implicit_gradient_draw_runs;
    const std::string_view fragment = p.meta.fragment;
    if (p.meta.sampled.size() > 32)
      throw std::runtime_error("too many native sampled texture elements");
    p.vertex = MakeShader(p.meta.vertex);
    if (p.meta.f_bytes && gpu.limits().maxBindGroups >= 4 &&
        fragment.find("@group(3)") == fragment.npos &&
        p.meta.vertex.find("@group(3)") == std::string::npos) {
      const auto offset = FragmentUniformDeclaration(fragment);
      if (offset != fragment.npos) {
        p.meta.fragment.replace(offset, kFragmentUniformBinding.size(),
                                "@group(3) @binding(0)");
        const auto entry = LayoutEntry(0, WGPUShaderStage_Fragment,
                                       WGPUBufferBindingType_Uniform, true,
                                       p.meta.f_bytes);
        p.fragment_group = Layout({&entry, 1});
      }
    }
    p.fragment = MakeShader(p.meta.fragment);
    auto layout = [&](bool run) {
      auto entries =
          std::array{LayoutEntry(0, WGPUShaderStage_Vertex,
                                 run ? WGPUBufferBindingType_ReadOnlyStorage
                                     : WGPUBufferBindingType_Uniform,
                                 true, std::max(16u, p.meta.v_bytes)),
                     LayoutEntry(1, WGPUShaderStage_Fragment,
                                 WGPUBufferBindingType_Uniform, true,
                                 p.meta.f_bytes)};
      return Layout({entries.data(),
                     p.meta.f_bytes && !p.fragment_group ? 2u : 1u});
    };
    p.ordinary_group = layout(false);
    const auto& limits = gpu.limits();
    p.both_candidate =
        (policy == RunPolicy::kTwoStage ||
         policy == RunPolicy::kAutoTwoStage) &&
        p.fragment_runs_allowed && !p.separate_fragment_draws &&
        !p.meta.both_vertex.empty() &&
        !p.meta.run_fragment.empty() && p.meta.both_stride == p.meta.v_bytes &&
        p.meta.run_f_stride == p.meta.f_bytes && p.meta.both_stride >= 16 &&
        p.meta.run_f_stride >= 16 && BothCapacity(p) >= kRunCutoff &&
        limits.maxStorageBuffersPerShaderStage >= 1 &&
        limits.maxDynamicStorageBuffersPerPipelineLayout >= 2 &&
        p.meta.run_locations <= limits.maxInterStageShaderVariables &&
        p.meta.run_variables <= limits.maxInterStageShaderVariables;
    if (p.fragment_runs_allowed && !p.meta.run.empty() &&
        p.meta.run_stride == p.meta.v_bytes && p.meta.run_stride >= 16 &&
        p.meta.run_stride <= kPageBytes / kRunCutoff &&
        policy != RunPolicy::kOrdinary && policy != RunPolicy::kRejected &&
        policy != RunPolicy::kPending) {
      p.run = MakeShader(p.meta.run);
      p.run_group = layout(true);
    }
    if (!programs.try_emplace(id, std::move(p)).second)
      throw std::runtime_error("duplicate native program artifact");
  }

  void MakeBothShaders(Program& p) {
    if (p.both_group) return;
    p.both_vertex = MakeShader(p.meta.both_vertex);
    p.run_fragment = MakeShader(p.meta.run_fragment);
    const auto entries = std::array{
        LayoutEntry(0, WGPUShaderStage_Vertex,
                    WGPUBufferBindingType_ReadOnlyStorage, true,
                    p.meta.both_stride),
        LayoutEntry(1, WGPUShaderStage_Fragment,
                    WGPUBufferBindingType_ReadOnlyStorage, true,
                    p.meta.run_f_stride)};
    p.both_group = Layout(entries);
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
  auto FindGeometry(const GeometryCacheKey& key) {
    auto hit = geometry_lookup.find(key);
    if (hit == geometry_lookup.end()) return geometry.end();
    auto it = hit->second;
    if (it != geometry.begin()) geometry.splice(geometry.begin(), geometry, it);
    return it;
  }
  void RemoveGeometry(std::list<GeometryEntry>::iterator it) {
    previous_geometry.reset();
    displaced.push_back({std::move(it->buffer), {}, it->bytes});
    geometry_bytes -= it->bytes;
    geometry_lookup.erase(it->key);
    geometry.erase(it);
  }
  void KeepGeometry(GeometryCacheKey key, Buffer b, uint32_t vertices,
                    size_t bytes) {
    geometry.push_front({key, std::move(b), vertices, bytes});
    geometry_lookup.emplace(std::move(key), geometry.begin());
    geometry_bytes += bytes;
    while (geometry.size() > 1 && (geometry.size() > kGeometryEntries ||
                                   geometry_bytes > kGeometryBytes)) {
      RemoveGeometry(std::prev(geometry.end()));
      hint_count = 0;
    }
  }
  void PrepareAttribute(const RfAttribute& a, GeometryKey key, uint32_t required,
                        const RfDrawPlan* gather, size_t prefix_limit,
                        BoundGeometry& g, size_t stream) {
    const size_t lanes = Lanes(a.shader_type),
                 component = ComponentBytes(a.type);
    const bool data = a.buffer.handle.kind != 0;
    const size_t stride = a.stride ? a.stride : a.size * component;
    if (!data) required = 1;
    GeometryCacheKey cache_key{key, {}};
    if (gather) {
      const auto& b = gather->index;
      cache_key.gather = PointGatherKey{
          b.handle.context_id, b.handle.slot, b.handle.generation,
          gather->index_type, gather->count, b.storage_generation,
          b.content_version, gather->index_offset};
    }
    auto existing = FindGeometry(cache_key);
    if (existing != geometry.end() && existing->vertices >= required) {
      g.buffers[stream] = existing->buffer.get();
      if (data) g.prefix = std::min(g.prefix, existing->vertices);
      return;
    }
    size_t count = required;
    if (data && !gather && prefix_limit > count) {
      const size_t available =
          1 + (a.buffer.bytes.len - a.offset - a.size * component) / stride;
      count = std::min(available, prefix_limit);
    }
    const size_t bytes = count * lanes * sizeof(float);
    std::vector<float> packed(count * lanes);
    if (data && !gather && a.type == 0x1406 && a.size == lanes &&
        stride == lanes * sizeof(float)) {
      std::memcpy(packed.data(), a.buffer.bytes.data + a.offset, bytes);
    } else {
      for (size_t i = 0; i < count; ++i) {
        const size_t vertex = gather ? IndexValue(*gather, i) : i;
        for (size_t j = 0; j < lanes; ++j) {
          packed[i * lanes + j] =
              !data         ? a.constant[j]
              : j >= a.size ? float(j == 3)
                            : Component(a.buffer.bytes.data + a.offset +
                                            vertex * stride + j * component,
                                        a.type, a.normalized);
        }
      }
    }
    auto gpu_buffer =
        MakeBuffer(bytes, WGPUBufferUsage_Vertex | WGPUBufferUsage_CopyDst);
    Write(gpu_buffer.get(), 0, packed.data(), bytes);
    RF_COUNT(geometry_upload_bytes, bytes);
    if (existing != geometry.end()) RemoveGeometry(existing);
    g.buffers[stream] = gpu_buffer.get();
    if (data) g.prefix = std::min(g.prefix, static_cast<uint32_t>(count));
    KeepGeometry(std::move(cache_key), std::move(gpu_buffer), count, bytes);
  }

  void PrepareIndices(const RfDrawPlan& d, BoundGeometry& g,
                      uint32_t start = 0) {
    const bool loop = d.mode == 2, fan = d.mode == 6;
    const bool expanded = loop || fan;
    if ((!d.index_type && !expanded) || g.points) return;
    const uint32_t primitives =
        expanded ? std::min(kPrimitiveBatch, d.count - (fan ? 2 : 0) - start)
                 : d.count;
    g.elements = primitives * (loop ? 2 : fan ? 3 : 1);
    GeometryKey key;
    key.words = {d.index.handle.context_id,
                 d.index.handle.slot,
                 d.index.handle.generation,
                 d.mode,
                 d.index_type,
                 d.first,
                 d.count,
                 start,
                 0,
                 1};
    key.wide = {d.index.storage_generation, d.index.content_version,
                d.index_offset};
    const bool strip = g.topology == WGPUPrimitiveTopology_LineStrip ||
                       g.topology == WGPUPrimitiveTopology_TriangleStrip;
    // WebGPU reserves the maximum strip index for restart. WebGL1 does not.
    const bool wide =
        expanded || d.index_type == 0x1405 ||
        (strip && d.index_type != 0x1401 && d.vertex_count >= 0x10000);
    g.index_format = wide ? WGPUIndexFormat_Uint32 : WGPUIndexFormat_Uint16;
    const GeometryCacheKey cache_key{key, {}};
    auto hit = FindGeometry(cache_key);
    if (hit != geometry.end()) {
      g.index = hit->buffer.get();
      return;
    }
    const size_t element_size = wide ? 4 : 2;
    const size_t bytes = Align(size_t(g.elements) * element_size, 4);
    std::vector<uint8_t> indices(bytes);
    size_t offset = 0;
    const auto add = [&](uint32_t index) {
      if (wide) {
        std::memcpy(indices.data() + offset, &index, sizeof(index));
      } else {
        const auto narrow = static_cast<uint16_t>(index);
        std::memcpy(indices.data() + offset, &narrow, sizeof(narrow));
      }
      offset += element_size;
    };
    if (expanded) {
      const auto anchor = IndexValue(d, 0);
      for (uint32_t i = start; i < start + primitives; ++i) {
        if (loop) {
          add(IndexValue(d, i));
          add(i + 1 == d.count ? anchor : IndexValue(d, i + 1));
        } else {
          add(anchor);
          add(IndexValue(d, i + 1));
          add(IndexValue(d, i + 2));
        }
      }
    } else if (d.index_type == (wide ? 0x1405 : 0x1403)) {
      std::memcpy(indices.data(), d.index.bytes.data + d.index_offset,
                  size_t(d.count) * element_size);
    } else {
      for (uint32_t i = 0; i < d.count; ++i) add(IndexValue(d, i));
    }
    auto b = MakeBuffer(bytes, WGPUBufferUsage_Index | WGPUBufferUsage_CopyDst);
    g.index = b.get();
    Write(g.index, 0, indices.data(), bytes);
    RF_COUNT(geometry_upload_bytes, bytes);
    KeepGeometry(cache_key, std::move(b), g.elements, bytes);
  }

  BoundGeometry PrepareGeometry(const RfDrawPlan& d) {
    const bool array = d.mode != 0 && !d.index_type;
    const bool contiguous = array && d.first && d.first == previous_array_end;
    previous_array_end = array ? d.vertex_count : 0;
    const bool expanded = d.mode == 2 || d.mode == 6;
    const bool gather = d.mode == 0 && d.index_type;
    const auto required = gather ? d.count : d.vertex_count;
    if (d.geometry_adjacent && previous_geometry && previous_mode == d.mode &&
        required <= previous_geometry->prefix &&
        (!d.index_type ||
         (d.first == previous_first && d.count == previous_count))) {
      RF_COUNT(geometry_adjacent_hits, 1);
      return *previous_geometry;
    }
    const auto displaced_before = displaced.size();
    BoundGeometry g;
    g.count = d.attribute_count;
    g.points = d.mode == 0;
    g.topology = (d.mode == 1 || d.mode == 2) ? WGPUPrimitiveTopology_LineList
                 : d.mode == 3                ? WGPUPrimitiveTopology_LineStrip
                 : (g.points || d.mode == 5)
                     ? WGPUPrimitiveTopology_TriangleStrip
                     : WGPUPrimitiveTopology_TriangleList;
    std::array<GeometryKey, 16> keys{};
    size_t total_stride = 0;
    for (size_t i = 0; i < g.count; ++i) {
      const auto& attr = d.attributes[i];
      keys[i] = AttributeKey(attr);
      g.slots[i] = attr.location;
      g.lanes[i] = Lanes(attr.shader_type);
      g.stride[i] = attr.buffer.handle.kind ? g.lanes[i] * 4 : 0;
      total_stride += g.stride[i];
    }
    // Never overpack a gap or a new storage/content version. A same-version
    // adjacent range may grow to a bounded covering prefix.
    constexpr size_t bucket = 16384;
    const auto prefix =
        contiguous && total_stride
            ? std::min({required <= bucket ? std::bit_ceil(size_t(required))
                                           : Align(required, bucket),
                        kGeometryBytes / total_stride,
                        size_t(gpu.limits().maxBufferSize / total_stride)})
            : 0;
    const size_t previous_hint_count = hint_count;
    for (size_t i = 0; i < g.count; ++i)
      PrepareAttribute(d.attributes[i], keys[i], required,
                       g.stride[i] && gather ? &d : nullptr,
                       i < previous_hint_count && keys[i] == hint[i] ? prefix : 0,
                       g, i);
    hint = keys;
    hint_count = gather ? 0 : g.count;
    PrepareIndices(d, g);
    // If a stream was displaced mid-prepare, this draw can still borrow it,
    // but the adjacency cache must not extend that borrow to another draw.
    if (!expanded && displaced.size() == displaced_before) {
      previous_geometry = g;
      previous_mode = d.mode;
      previous_first = d.first;
      previous_count = d.count;
    } else {
      previous_geometry.reset();
    }
    return g;
  }

  PipelineKeyWords PipelineKey(const BoundGeometry& g, const RfRaster& r,
                               uint32_t sample_mask) {
    const bool strip = g.topology == WGPUPrimitiveTopology_LineStrip ||
                       g.topology == WGPUPrimitiveTopology_TriangleStrip;
    PipelineKeyWords key{uint32_t(g.topology),
                         strip ? uint32_t(g.index_format) : 0u,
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
                         std::bit_cast<uint32_t>(r.polygon_offset_clamp),
                         uint32_t(current.auxiliary_format()) |
                             (uint32_t(current.color->format) << 8) |
                             (uint32_t(current.has_depth) << 16) |
                             (uint32_t(current.has_stencil) << 17),
                         uint32_t(current.opaque),
                         sample_mask,
                         g.points,
                         uint32_t(g.count)};
    size_t n = 21;
    if (current.has_stencil && (r.flags & RF_STENCIL)) {
      for (const auto* face : {&r.stencil_front, &r.stencil_back}) {
        for (auto v : {face->func, face->fail, face->depth_fail, face->pass})
          key[n++] = v;
      }
      key[n++] = r.stencil_front.compare_mask & 0xff;
      key[n++] = r.stencil_front.write_mask & 0xff;
    }
    for (size_t i = 0; i < g.count; ++i) {
      key[n++] = g.slots[i] | (g.lanes[i] << 8) | (g.stride[i] << 16);
    }
    return key;
  }
  WGPURenderPipeline GetPipeline(Program& p, const BoundGeometry& g,
                                 const RfRaster& r, bool run,
                                 uint32_t sample_mask, bool create = true,
                                 bool both = false) {
    auto key = PipelineKey(g, r, sample_mask);
    auto& variants = both ? p.both_variants : p.variants;
    if (run) {
      if (both ? !p.both_vertex : !p.run) return nullptr;
      if (auto found = variants.find(key); found != variants.end()) {
        if (!found->second->done) gpu.Wait(found->second->future, 0);
        if (!found->second->done)
          RF_COUNT(run_pending, 1);
        else if (!found->second->pipeline)
          RF_COUNT(run_rejected, 1);
        return found->second->pipeline.get();
      }
      if (!create) return nullptr;
    } else {
      if (p.last_pipeline && p.last_pipeline_key == key)
        return p.last_pipeline;
      if (auto found = p.ordinary.find(key); found != p.ordinary.end()) {
        p.last_pipeline_key = key;
        return p.last_pipeline = found->second.get();
      }
    }
    std::array<WGPUVertexAttribute, 16> attrs{};
    std::array<WGPUVertexBufferLayout, 16> streams{};
    for (size_t i = 0; i < g.count; ++i) {
      attrs[i] = WGPU_VERTEX_ATTRIBUTE_INIT;
      attrs[i].format = Format(g.lanes[i]);
      attrs[i].shaderLocation = g.slots[i];
      streams[i] = WGPU_VERTEX_BUFFER_LAYOUT_INIT;
      streams[i].arrayStride = g.stride[i];
      streams[i].stepMode =
          g.points ? WGPUVertexStepMode_Instance : WGPUVertexStepMode_Vertex;
      streams[i].attributes = &attrs[i];
      streams[i].attributeCount = 1;
    }
    auto target = WGPU_COLOR_TARGET_STATE_INIT;
    target.format = current.color->format;
    target.writeMask = r.color_mask & (current.opaque ? 7 : 15);
    auto blend = WGPU_BLEND_STATE_INIT;
    if (r.flags & RF_BLEND) {
      const auto component = [](uint32_t equation, uint32_t src, uint32_t dst,
                                bool alpha) {
        const auto op = BlendOp(equation);
        if (op == WGPUBlendOperation_Min || op == WGPUBlendOperation_Max)
          return WGPUBlendComponent{op, WGPUBlendFactor_One, WGPUBlendFactor_One};
        return WGPUBlendComponent{op, BlendFactor(src, alpha),
                                  BlendFactor(dst, alpha)};
      };
      blend.color = component(r.blend_equation_rgb, r.blend_src_rgb,
                              r.blend_dst_rgb, false);
      blend.alpha = component(r.blend_equation_alpha, r.blend_src_alpha,
                              r.blend_dst_alpha, true);
      target.blend = &blend;
    }
    auto fragment = WGPU_FRAGMENT_STATE_INIT;
    fragment.module = both ? p.run_fragment.get() : p.fragment.get();
    fragment.entryPoint = g.points ? Text("refralPointMain")
                                   : Text(both ? p.meta.run_fragment_entry
                                               : p.meta.fragment_entry);
    fragment.targetCount = 1;
    fragment.targets = &target;
    auto dp = WGPU_DEPTH_STENCIL_STATE_INIT;
    dp.format = current.auxiliary_format();
    if (current.auxiliary && dp.format != WGPUTextureFormat_Stencil8) {
      const bool depth_test = current.has_depth && (r.flags & RF_DEPTH_TEST);
      dp.depthWriteEnabled = depth_test && (r.flags & RF_DEPTH_WRITE)
                                 ? WGPUOptionalBool_True
                                 : WGPUOptionalBool_False;
      dp.depthCompare =
          depth_test ? Compare(r.depth_func) : WGPUCompareFunction_Always;
    }
    if (current.has_stencil && (r.flags & RF_STENCIL)) {
      dp.stencilFront = StencilFace(r.stencil_front);
      dp.stencilBack = StencilFace(r.stencil_back);
      dp.stencilReadMask = r.stencil_front.compare_mask & 0xff;
      dp.stencilWriteMask = r.stencil_front.write_mask & 0xff;
    }
    if (!g.points && current.has_depth && (r.flags & RF_POLYGON_OFFSET) &&
        g.topology != WGPUPrimitiveTopology_LineList &&
        g.topology != WGPUPrimitiveTopology_LineStrip &&
        std::isfinite(r.polygon_offset_units) &&
        std::isfinite(r.polygon_offset_factor)) {
      dp.depthBias =
          std::clamp<double>(std::round(r.polygon_offset_units), INT32_MIN,
                             INT32_MAX);
      dp.depthBiasSlopeScale = r.polygon_offset_factor;
      dp.depthBiasClamp = r.polygon_offset_clamp;
    }
    auto desc = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    auto& resources = Resources(p, sample_mask);
    desc.layout = both ? resources.both.get()
                       : run ? resources.run.get() : resources.ordinary.get();
    desc.vertex.module = both ? p.both_vertex.get()
                              : run ? p.run.get() : p.vertex.get();
    desc.vertex.entryPoint =
        g.points ? Text("refralPointMain")
                 : Text(both ? p.meta.both_vertex_entry
                             : run ? p.meta.run_entry : p.meta.vertex_entry);
    desc.vertex.bufferCount = g.count;
    desc.vertex.buffers = streams.data();
    desc.primitive.topology = g.topology;
    desc.primitive.unclippedDepth = (r.flags & RF_DEPTH_CLAMP) != 0;
    if (g.index && (g.topology == WGPUPrimitiveTopology_LineStrip ||
                    g.topology == WGPUPrimitiveTopology_TriangleStrip))
      desc.primitive.stripIndexFormat = g.index_format;
    desc.primitive.frontFace = r.front_face == 0x901 && !g.points
                                   ? WGPUFrontFace_CW
                                   : WGPUFrontFace_CCW;
    if (!g.points && (r.flags & RF_CULL) &&
        g.topology != WGPUPrimitiveTopology_LineList &&
        g.topology != WGPUPrimitiveTopology_LineStrip)
      desc.primitive.cullMode =
          r.cull_face == 0x404 ? WGPUCullMode_Front : WGPUCullMode_Back;
    desc.depthStencil = current.auxiliary ? &dp : nullptr;
    desc.fragment = &fragment;
    RF_COUNT(pipelines, 1);
    if (!run) {
      p.last_pipeline_key = key;
      return p.last_pipeline = p.ordinary
          .emplace(key,
                   Pipeline(gpu.procs().deviceCreateRenderPipeline(gpu.device(),
                                                                   &desc)))
          .first->second.get();
    }
    auto owner = std::make_unique<Program::Variant>();
    auto* variant = owner.get();
    variants.emplace(std::move(key), std::move(owner));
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

  WGPUBindGroup Driver(const RfRaster& r, uint32_t count, bool points) {
    const size_t bytes = std::max(32u, count);
    const std::array<uint32_t, 6> key{std::bit_cast<uint32_t>(r.depth_range[0]),
                                      std::bit_cast<uint32_t>(r.depth_range[1]),
                                      ((current.color->height & 65535) << 16) |
                                          (current.color->width & 65535),
                                      uint32_t(bytes),
                                      points ? uint32_t(r.viewport[2]) : 0,
                                      points ? uint32_t(r.viewport[3]) : 0};
    if (!drivers.empty() && drivers.front().key == key)
      return drivers.front().group.get();
    const auto hit = driver_lookup.find(key);
    if (hit != driver_lookup.end()) {
      drivers.splice(drivers.begin(), drivers, hit->second);
    } else {
      std::vector<uint32_t> data(Align(bytes, 4) / 4);
      std::copy_n(key.begin(), 3, data.begin());
      data[3] = 0x817f7f7f;
      data[4] = 1u << 20;
      data[6] = key[4];
      data[7] = key[5];
      auto buffer =
          MakeBuffer(bytes, WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst);
      Write(buffer.get(), 0, data.data(), bytes);
      auto entry = GroupEntry(0, buffer.get(), bytes);
      auto group = MakeGroup(driver_layout.get(), {&entry, 1});
      drivers.push_front({key, std::move(buffer), std::move(group)});
      driver_lookup.emplace(key, drivers.begin());
      driver_bytes += bytes;
      while (drivers.size() > 1 &&
             (drivers.size() > 32 || driver_bytes > 65536)) {
        auto& old = drivers.back();
        if (old.group.get() == active_driver) active_driver = nullptr;
        driver_bytes -= old.key[3];
        displaced.push_back(
            {std::move(old.buffer), std::move(old.group), old.key[3]});
        driver_lookup.erase(old.key);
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
        data.len == last_v_len && Same(last_v.data(), data.data, data.len)) {
      RF_COUNT(vertex_uniform_reuses, 1);
      return last_v_slot;
    }
    std::array<uint8_t, 16> padded{};
    const auto* upload = data.data;
    if (data.len < padded.size()) {
      if (data.len) std::memcpy(padded.data(), data.data, data.len);
      upload = padded.data();
    }
    auto slot = Stage(vertices, WGPUBufferUsage_Uniform,
                      upload, std::max(padded.size(), data.len),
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
    if (!d.fragment.len) return {};
    if (d.program == last_f_program && d.f_version != UINT64_MAX &&
        d.f_version == last_f_version) {
      RF_COUNT(fragment_uniform_reuses, 1);
      return last_f_slot;
    }
    last_f_slot =
        Stage(fragments, WGPUBufferUsage_Uniform, d.fragment.data,
              d.fragment.len, gpu.limits().minUniformBufferOffsetAlignment);
    RF_COUNT(fragment_uniform_bytes, d.fragment.len);
    last_f_program = d.program;
    last_f_version = d.f_version;
    return last_f_slot;
  }
  WGPUBindGroup UniformGroup(Program& p, Slot v, Slot f, size_t run_bytes = 0) {
    const bool run = run_bytes != 0;
    auto& groups = run ? p.run_bindings : p.ordinary_bindings;
    const BindKey key{v.page, p.fragment_group ? 0 : f.page, run_bytes};
    if (p.last_uniform_group && p.last_group_key == key)
      return p.last_uniform_group;
    p.last_group_key = key;
    auto found = groups.find(key);
    if (found != groups.end())
      return p.last_uniform_group = found->second.get();
    auto& stream = run ? storage : vertices;
    const bool combined = p.meta.f_bytes && !p.fragment_group;
    auto entries = std::array{
        GroupEntry(0, stream.pages[v.page].gpu.get(),
                   run ? run_bytes : std::max(16u, p.meta.v_bytes)),
        GroupEntry(1,
                   combined ? fragments.pages[f.page].gpu.get() : nullptr,
                   p.meta.f_bytes)};
    return p.last_uniform_group = groups
        .emplace(key,
                 MakeGroup(run ? p.run_group.get() : p.ordinary_group.get(),
                           {entries.data(), combined ? 2u : 1u}))
        .first->second.get();
  }

  void BindFragment(Program& p, Slot f) {
    if (!p.last_fragment_group || p.last_fragment_page != f.page) {
      auto it = p.fragment_bindings.find(f.page);
      if (it == p.fragment_bindings.end()) {
        const auto entry = GroupEntry(0, fragments.pages[f.page].gpu.get(),
                                      p.meta.f_bytes);
        it = p.fragment_bindings
                 .emplace(f.page, MakeGroup(p.fragment_group.get(), {&entry, 1}))
                 .first;
      }
      p.last_fragment_page = f.page;
      p.last_fragment_group = it->second.get();
    }
    if (active_fragment == p.last_fragment_group && fragment_offset == f.offset)
      return;
    gpu.procs().renderPassEncoderSetBindGroup(pass.get(), 3,
                                             p.last_fragment_group, 1,
                                             &f.offset);
    active_fragment = p.last_fragment_group;
    fragment_offset = f.offset;
    RF_COUNT(slot3_binds, 1);
  }

  bool Scissor(const RfRaster& r) {
    const auto width = current.color->width, height = current.color->height;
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
            uint32_t count, std::optional<Slot> fragment = std::nullopt) {
    BeginPass();
    if (active_pipeline != pipeline) {
      gpu.procs().renderPassEncoderSetPipeline(pass.get(), pipeline);
      active_pipeline = pipeline;
      active_uniform = nullptr;
    }
    const auto& r = d.raster;
    const bool stencil_test = current.has_stencil && (r.flags & RF_STENCIL);
    if (!dynamic_state ||
        !Same(&*dynamic_state, &r, offsetof(RfRaster, stencil_front)) ||
        (stencil_test &&
         dynamic_state->stencil_front.reference != r.stencil_front.reference)) {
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
      if (stencil_test)
        gpu.procs().renderPassEncoderSetStencilReference(
            pass.get(), std::clamp(r.stencil_front.reference, 0, 255));
      dynamic_state = r;
    }
    BindUniform(group, new_offsets, count);
    if (fragment) BindFragment(*d.program, *fragment);
    if (active_sampled != d.sampled.get()) {
      gpu.procs().renderPassEncoderSetBindGroup(pass.get(), 1, d.sampled.get(),
                                                0, nullptr);
      active_sampled = d.sampled.get();
      RF_COUNT(slot1_binds, 1);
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
    BindIndex(d.geometry);
  }
  void BindUniform(WGPUBindGroup group, std::array<uint32_t, 2> new_offsets,
                   uint32_t count) {
    if (active_uniform == group && new_offsets == offsets) return;
    gpu.procs().renderPassEncoderSetBindGroup(pass.get(), 0, group, count,
                                              new_offsets.data());
    active_uniform = group;
    offsets = new_offsets;
    RF_COUNT(slot0_binds, 1);
  }
  void BindIndex(const BoundGeometry& g) {
    if (g.index &&
        (bound_index != g.index || bound_index_format != g.index_format)) {
      gpu.procs().renderPassEncoderSetIndexBuffer(
          pass.get(), g.index, g.index_format, 0, WGPU_WHOLE_SIZE);
      bound_index = g.index;
      bound_index_format = g.index_format;
      RF_COUNT(index_binds, 1);
    }
  }
  void Emit(const PreparedDraw& d, uint32_t instances,
            uint32_t first_instance = 0) {
    if (d.geometry.points)
      gpu.procs().renderPassEncoderDraw(pass.get(), 4, d.count, 0, d.first);
    else if (d.geometry.index)
      gpu.procs().renderPassEncoderDrawIndexed(pass.get(), d.geometry.elements,
                                               instances, 0, 0, first_instance);
    else
      gpu.procs().renderPassEncoderDraw(pass.get(), d.count, instances, d.first,
                                        first_instance);
    RF_COUNT(physical_draws, 1);
    if (audit && current.color != &default_color) {
      ++stats.offscreen_draws;
      stats.offscreen_cube_face_draws += current.cube_face;
    }
  }
  void FlushRange() {
    if (!pending_range_count) return;
    gpu.procs().renderPassEncoderDraw(pass.get(), pending_range_count, 1,
                                      pending_range_first, 0);
    pending_range_count = 0;
    RF_COUNT(physical_draws, 1);
  }
  void StageRange(uint32_t first, uint32_t count) {
    // Only independent, complete GL triangle triples may be joined.
    if (pending_range_count &&
        uint64_t(pending_range_first) + pending_range_count == first &&
        uint64_t(pending_range_count) + count <= UINT32_MAX) {
      pending_range_count += count;
      return;
    }
    FlushRange();
    pending_range_first = first;
    pending_range_count = count;
  }
  bool UniformPageExhausted(const Stream& stream, size_t bytes) {
    return stream.index + 1 == kMaxUniformPages &&
           Align(stream.pages[stream.index].next,
                 gpu.limits().minUniformBufferOffsetAlignment) +
                   bytes >
               kPageBytes;
  }
  void BindUniformRows(const PreparedDraw& d, WGPURenderPipeline pipeline,
                       Slot v, Slot f, size_t run_bytes = 0) {
    const auto group = UniformGroup(*d.program, v, f, run_bytes);
    if (d.program->fragment_group) {
      Bind(d, pipeline, group, {v.offset, 0}, 1, f);
    } else {
      Bind(d, pipeline, group, {v.offset, f.offset}, d.fragment.len ? 2 : 1);
    }
  }
  void Encode(const PreparedDraw& d, RfBytes data, bool defer_range = false) {
    // Queue writes are ordered relative to earlier command submissions. Rewind
    // the bounded pages only after submitting the preceding commands.
    if (UniformPageExhausted(vertices, std::max<size_t>(16, data.len)) ||
        (d.fragment.len && UniformPageExhausted(fragments, d.fragment.len)))
      FlushEncoded();
    auto f = FragmentRow(d);
    auto v = VertexRow(*d.program, data);
    BindUniformRows(d, d.pipeline, v, f);
    if (defer_range)
      StageRange(d.first, d.count);
    else
      Emit(d, 1);
  }
  uint32_t MaxRows(uint32_t stride) const {
    return std::min<uint64_t>(
        kRunRows, std::min<uint64_t>(kPageBytes,
                                     gpu.limits().maxStorageBufferBindingSize) /
                      stride);
  }
  uint32_t BothCapacity(const Program& p) const {
    const size_t alignment = gpu.limits().minStorageBufferOffsetAlignment;
    const size_t limit = gpu.limits().maxStorageBufferBindingSize;
    if (!p.meta.both_stride || !p.meta.run_f_stride || alignment >= kPageBytes)
      return 0;
    return std::min({limit / p.meta.both_stride, limit / p.meta.run_f_stride,
                     (kPageBytes - alignment + 1) /
                         (size_t(p.meta.both_stride) + p.meta.run_f_stride)});
  }
  bool PopOptionalScope() {
    bool ok = false;
    auto cb = WGPU_POP_ERROR_SCOPE_CALLBACK_INFO_INIT;
    cb.mode = WGPUCallbackMode_WaitAnyOnly;
    cb.userdata1 = &ok;
    cb.callback = [](WGPUPopErrorScopeStatus status, WGPUErrorType type,
                     WGPUStringView, void* out, void*) {
      *static_cast<bool*>(out) = status == WGPUPopErrorScopeStatus_Success &&
                                 type == WGPUErrorType_NoError;
    };
    return gpu.Wait(gpu.procs().devicePopErrorScope(gpu.device(), cb)) && ok;
  }
  WGPUBindGroup PrepareBothGroup(Program& p, size_t page, uint32_t rows) {
    const auto key = std::pair{page, rows};
    if (auto it = p.both_bindings.find(key); it != p.both_bindings.end())
      return it->second.get();
    const bool fresh = page == storage.pages.size();
    gpu.procs().devicePushErrorScope(gpu.device(), WGPUErrorFilter_OutOfMemory);
    gpu.procs().devicePushErrorScope(gpu.device(), WGPUErrorFilter_Validation);
    Group group;
    try {
      if (fresh)
        storage.pages.push_back(
            {MakeBuffer(kPageBytes,
                        WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst),
             std::vector<uint8_t>(kPageBytes), 0, 0});
      const auto buffer = storage.pages[page].gpu.get();
      const auto entries =
          std::array{GroupEntry(0, buffer, size_t(rows) * p.meta.both_stride),
                     GroupEntry(1, buffer, size_t(rows) * p.meta.run_f_stride)};
      group = MakeGroup(p.both_group.get(), entries);
    } catch (const std::exception&) {
      // Optional resources may fail. The untouched CPU slab is authoritative.
    }
    const bool valid = PopOptionalScope();
    const bool memory = PopOptionalScope();
    if (!group || !valid || !memory || gpu.Lost()) {
      if (fresh && page < storage.pages.size()) storage.pages.pop_back();
      return nullptr;
    }
    try {
      return p.both_bindings.emplace(key, std::move(group)).first->second.get();
    } catch (const std::bad_alloc&) {
      if (fresh) storage.pages.pop_back();
      return nullptr;
    }
  }
  void ObserveRunLength(uint32_t rows) {
    if (rows >= kRunCutoff) {
      short_runs = 0;
      next_backoff = kFirstRunBackoff;
    } else if (!backoff && ++short_runs == kRunCutoff) {
      short_runs = 0;
      backoff = next_backoff;
      next_backoff = std::min(next_backoff * 2, kMaxRunBackoff);
    }
  }
  void DrainBoth() {
    if (!pending_both || !pending_both->rows) return;
    auto& run = *pending_both;
    if (policy == RunPolicy::kAutoTwoStage) ObserveRunLength(run.rows);
    auto& p = *run.draw.program;
    auto* v = slab.get();
    auto* f = v + size_t(run.capacity) * p.meta.both_stride;
    const size_t v_bytes = size_t(run.rows) * p.meta.both_stride;
    const size_t f_bytes = size_t(run.rows) * p.meta.run_f_stride;
    if (!both_disabled && run.rows >= kRunCutoff) {
      const size_t align = gpu.limits().minStorageBufferOffsetAlignment;
      size_t page = storage.index;
      const size_t offset =
          page < storage.pages.size() ? storage.pages[page].next : 0;
      if (Align(Align(offset, align) + v_bytes, align) + f_bytes > kPageBytes)
        ++page;
      if (page < kMaxRunPages) {
        if (auto group = PrepareBothGroup(p, page, run.rows)) {
          storage.index = page;
          const auto vs =
              Stage(storage, WGPUBufferUsage_Storage, v, v_bytes, align);
          const auto fs =
              Stage(storage, WGPUBufferUsage_Storage, f, f_bytes, align);
          Bind(run.draw, run.draw.variant, group, {vs.offset, fs.offset}, 2);
          Emit(run.draw, run.rows);
          RF_COUNT(fused_rows, run.rows);
          RF_COUNT(two_stage_rows, run.rows);
          run.rows = 0;
          return;
        }
      }
      both_disabled = true;
    }
    if (gpu.Lost())
      throw std::runtime_error("device lost during two-stage draw");
    RF_COUNT(two_stage_fallback_rows, run.rows);
    run.draw.f_version = UINT64_MAX;  // Each replay gets its own saved F row.
    for (uint32_t i = 0; i < run.rows; ++i) {
      run.draw.fragment = {f + size_t(i) * p.meta.run_f_stride,
                           p.meta.run_f_stride};
      Encode(run.draw, {v + size_t(i) * p.meta.both_stride, p.meta.both_stride});
    }
    run.rows = 0;
  }
  void AppendBoth(RfBytes v, RfBytes f) {
    auto& run = *pending_both;
    if (run.rows == run.capacity) DrainBoth();
    std::memcpy(slab.get() + size_t(run.rows) * v.len, v.data, v.len);
    std::memcpy(
        slab.get() + size_t(run.capacity) * v.len + size_t(run.rows) * f.len,
        f.data, f.len);
    ++run.rows;
  }
  static bool SameBothDraw(const PreparedDraw& a, const PreparedDraw& b) {
    const auto& x = a.geometry;
    const auto& y = b.geometry;
    return a.program == b.program && a.pipeline == b.pipeline &&
           a.sampled.get() == b.sampled.get() && a.driver == b.driver &&
           a.first == b.first && a.count == b.count &&
           Same(&a.raster, &b.raster, sizeof(a.raster)) && x.count == y.count &&
           x.index == y.index && x.elements == y.elements &&
           x.index_format == y.index_format &&
           std::equal(x.buffers.begin(), x.buffers.begin() + x.count,
                      y.buffers.begin());
  }
  void DrainRows() {
    if (!pending || !pending->rows) return;
    auto& p = *pending;
    uint32_t emitted = 0;
    if (p.rows >= kRunCutoff && p.draw.variant) {
      if (storage.index == kMaxRunPages ||
          (p.draw.fragment.len &&
           UniformPageExhausted(fragments, p.draw.fragment.len)))
        FlushEncoded();
      auto f = FragmentRow(p.draw);
      const auto alignment = gpu.limits().minStorageBufferOffsetAlignment;
      while (p.rows - emitted >= kRunCutoff) {
        if (storage.index == kMaxRunPages) {
          // The CPU slab still owns the suffix. Submit only the encoded
          // prefix and restage F in the new encoder's uniform stream.
          FlushEncoded();
          f = FragmentRow(p.draw);
        }
        const size_t next = storage.index < storage.pages.size()
                                ? storage.pages[storage.index].next
                                : 0;
        const size_t first = Align(next, alignment);
        const size_t available = (kPageBytes - first) / p.stride;
        // When the row-count cap, not bytes, limits a full slab, prefer a
        // fresh page to fragmenting one dense draw into two GPU commands.
        // Byte-limited rows still share pages across adjacent templates.
        if (p.rows - emitted == kRunRows && available < kRunRows &&
            storage.index + 1 < kMaxRunPages) {
          ++storage.index;
          continue;
        }
        if (available < kRunCutoff) {
          ++storage.index;
          continue;
        }
        const uint32_t rows =
            std::min<uint32_t>(p.rows - emitted, available);
        const size_t bytes = size_t(rows) * p.stride;
        auto v =
            Stage(storage, WGPUBufferUsage_Storage,
                  slab.get() + size_t(emitted) * p.stride, bytes, alignment);
        BindUniformRows(p.draw, p.draw.variant, v, f, bytes);
        if (p.draw.program->separate_fragment_draws) {
          for (uint32_t i = 0; i < rows; ++i) Emit(p.draw, 1, i);
          RF_COUNT(first_instance_draws, rows);
        } else {
          Emit(p.draw, rows);
          RF_COUNT(fused_rows, rows);
        }
        emitted += rows;
      }
    }
    // Only replay rows that have not already used storage.
    for (uint32_t i = emitted; i < p.rows; ++i)
      Encode(p.draw, {slab.get() + i * p.stride, p.stride});
    p.rows = 0;
  }
  void Break() {
    FlushRange();
    if (pending_both) {
      DrainBoth();
      pending_both.reset();
    }
    const auto* anchor = pending             ? &pending->draw
                         : ordinary_template ? &*ordinary_template
                                             : nullptr;
    if (IsAuto() && anchor && anchor->run_candidate)
      ObserveRunLength(anchor_rows);
    DrainRows();
    pending.reset();
    ordinary_template.reset();
    anchor_rows = retry_run_at = 0;
  }
  void Append(RfBytes row) {
    auto& run = *pending;
    if (run.rows == run.capacity) DrainRows();
    auto* destination = slab.get() + size_t(run.rows++) * run.stride;
    // Animometer's 32-byte row is common enough to copy inline. All other
    // certified layouts use the same bounded slab and the exact row size.
    if (row.len == 32)
      std::memcpy(destination, row.data, 32);
    else
      std::memcpy(destination, row.data, row.len);
  }
  void StartRun(PreparedDraw&& plan, RfBytes vertex) {
    const auto stride = static_cast<uint32_t>(vertex.len);
    pending.emplace(PendingRun{std::move(plan), stride, 0, MaxRows(stride)});
    Append(vertex);
  }

  bool IsAuto() const {
    return policy == RunPolicy::kAuto || policy == RunPolicy::kAutoTwoStage;
  }

  WGPURenderPipeline BothPipeline(const PreparedDraw& plan) {
    auto& p = *plan.program;
    if (p.last_both_ordinary == plan.pipeline &&
        (p.last_both_pipeline || p.last_both_frame == frame_serial))
      return p.last_both_pipeline;
    MakeBothShaders(p);
    p.last_both_ordinary = plan.pipeline;
    p.last_both_frame = frame_serial;
    return p.last_both_pipeline = GetPipeline(p, plan.geometry, plan.raster,
                                               true, plan.sample_mask, true,
                                               true);
  }

  uint32_t Draw(const RfDrawPlan& d) {
    const Program* changing_fragment = nullptr;
    if (policy == RunPolicy::kAutoTwoStage && prior_draws >= kRunWindow &&
        !backoff && !both_disabled && !pending_both && d.target.is_default &&
        d.mode == 4 && !d.fragment_adjacent && d.geometry_adjacent &&
        (d.sampled_previous || !d.sampled_count)) {
      const auto* anchor = pending             ? &pending->draw
                           : ordinary_template ? &*ordinary_template
                                               : nullptr;
      if (anchor && anchor->program->both_candidate &&
          anchor->program == previous_f_program &&
          anchor->f_version != d.fragment_version && previous_mode == d.mode &&
          anchor->first == d.first && anchor->count == d.count &&
          Same(&anchor->raster, &d.raster, sizeof(d.raster)) &&
          anchor->fragment.len == d.fragment.len && d.fragment.len &&
          !Same(anchor->fragment.data, d.fragment.data, d.fragment.len))
        changing_fragment = anchor->program;
    }
    if (!pending_both || !d.target.is_default) Break();
    CaptureSamples(d);
    if ((d.mode == 6 && d.count < 3) || (d.mode == 2 && d.count < 2) ||
        (d.mode >= 4 && (d.raster.flags & RF_CULL) &&
         d.raster.cull_face == 0x408)) {
      Break();
      previous_geometry.reset();
      return RF_OK;
    }
    const auto& r = d.raster;
    if (!d.target.width || !d.target.height || !r.viewport[2] ||
        !r.viewport[3] || r.viewport[0] >= int64_t(d.target.width) ||
        r.viewport[1] >= int64_t(d.target.height) ||
        int64_t(r.viewport[0]) + r.viewport[2] <= 0 ||
        int64_t(r.viewport[1]) + r.viewport[3] <= 0) {
      Break();
      previous_geometry.reset();
      return RF_OK;
    }
    if (r.depth_range[0] > r.depth_range[1])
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
      // Break() has consumed the preceding anchor. Reuse one owned staging
      // span for the new anchor, without allocating on each material change.
      if (!d.fragment_adjacent || previous_f_program != &p ||
          previous_f_version != plan.f_version) {
        if (d.fragment.len < p.meta.f_bytes) return RF_INVALID_ABI;
        fragment_payload.assign(d.fragment.data,
                                d.fragment.data + p.meta.f_bytes);
        previous_f_program = &p;
        previous_f_version = plan.f_version;
      }
      plan.fragment = {fragment_payload.data(), fragment_payload.size()};
    }
    const auto [sampled, sample_mask] = ResolveSamples(p);
    gpu.procs().bindGroupAddRef(sampled);
    plan.sampled.reset(sampled);
    plan.pipeline = GetPipeline(p, plan.geometry, r, false, sample_mask);
    plan.driver = Driver(r, p.meta.driver_bytes, plan.geometry.points);
    plan.sample_mask = sample_mask;
    if (policy == RunPolicy::kTwoStage || pending_both ||
        changing_fragment == &p) {
      const bool eligible =
          !both_disabled && d.target.is_default && d.mode == 4 &&
          !(r.flags & (RF_BLEND | RF_STENCIL)) && p.both_candidate &&
          d.vertex.len == p.meta.both_stride &&
          plan.fragment.len == p.meta.run_f_stride;
      if (pending_both && eligible && SameBothDraw(pending_both->draw, plan)) {
        AppendBoth(d.vertex, plan.fragment);
        ++frame_draws;
        RF_COUNT(logical_draws, 1);
        return RF_OK;
      }
      Break();
      if (eligible && !both_disabled &&
          (policy == RunPolicy::kTwoStage ||
           (changing_fragment == &p && !backoff))) {
        plan.variant = BothPipeline(plan);
        if (plan.variant) {
          const auto f = plan.fragment;
          const auto capacity = BothCapacity(p);
          plan.fragment = {};
          pending_both.emplace(PendingBoth{std::move(plan), 0, capacity});
          AppendBoth(d.vertex, f);
          ++frame_draws;
          RF_COUNT(logical_draws, 1);
          return RF_OK;
        }
      }
    }
    const bool suppressed = backoff != 0;
    if (suppressed) --backoff;
    // Audit denied shapes against the ordinary linked V block.
    if (!p.fragment_runs_allowed && IsAuto() &&
        prior_draws >= kRunWindow && d.target.is_default && d.mode == 4 &&
        d.vertex.len >= 16 && d.vertex.len == p.meta.v_bytes &&
        MaxRows(d.vertex.len) >= kRunCutoff)
      RF_COUNT(run_derivative_denied, 1);
    if (d.target.is_default && d.mode == 4 && d.vertex.len &&
        d.vertex.len == p.meta.run_stride && MaxRows(d.vertex.len) >= kRunCutoff) {
      if (policy == RunPolicy::kRejected) RF_COUNT(run_rejected, 1);
      if (policy == RunPolicy::kPending) RF_COUNT(run_pending, 1);
      plan.run_candidate = p.run &&
          (policy == RunPolicy::kReady ||
           (IsAuto() && prior_draws >= kRunWindow));
      if (plan.run_candidate) {
        if (suppressed) {
          RF_COUNT(run_suppressed, 1);
        } else {
          // Only request a new automatic variant once a repeated geometry
          // streak is proved. The ready override requests immediately.
          plan.variant = GetPipeline(p, plan.geometry, r, true, sample_mask,
                                     policy == RunPolicy::kReady);
        }
      }
    }
    anchor_rows = 1;
    retry_run_at = kRunCutoff;
    ++frame_draws;
    RF_COUNT(logical_draws, 1);
    if (plan.variant) {
      StartRun(std::move(plan), d.vertex);
    } else {
      Encode(plan, d.vertex,
             d.target.is_default && d.mode == 4 && !plan.geometry.index &&
                 plan.count % 3 == 0 &&
                 uint64_t(plan.first) + plan.count + 3 <= plan.geometry.prefix);
      if (d.mode == 2 || d.mode == 6) {
        const auto primitives = d.count - (d.mode == 6 ? 2 : 0);
        for (uint32_t start = kPrimitiveBatch; start < primitives;
             start += kPrimitiveBatch) {
          PrepareIndices(d, plan.geometry, start);
          BindIndex(plan.geometry);
          Emit(plan, 1);
        }
      } else if (d.target.is_default) {
        ordinary_template.emplace(std::move(plan));
      }
    }
    return RF_OK;
  }
  uint32_t Repeat(const RfRepeatDraw& d) {
    const auto vertex = d.vertex;
    const auto same_range = [&](const PreparedDraw& p) {
      return p.first == d.first && p.count == d.count;
    };
    if (pending_both) {
      if (!same_range(pending_both->draw)) return RF_UNSUPPORTED;
      auto& p = *pending_both->draw.program;
      if (vertex.len != p.meta.both_stride ||
          fragment_payload.size() != p.meta.run_f_stride)
        return RF_INVALID_ABI;
      AppendBoth(vertex, {fragment_payload.data(), fragment_payload.size()});
      ++frame_draws;
      RF_COUNT(logical_draws, 1);
      return RF_OK;
    }
    if (!pending && !ordinary_template) return RF_UNSUPPORTED;
    if (pending && !same_range(pending->draw)) return RF_UNSUPPORTED;
    const bool range_changed =
        ordinary_template && !same_range(*ordinary_template);
    if (range_changed) {
      auto& plan = *ordinary_template;
      const auto end = uint64_t(d.first) + d.count;
      if (plan.geometry.index || end > plan.geometry.prefix) {
        FlushRange();
        RF_COUNT(range_prefix_misses, 1);
        return RF_UNSUPPORTED;
      }
      plan.first = d.first;
      plan.count = d.count;
      // A varying range is not evidence of an identical draw-run streak.
      plan.run_candidate = false;
      if (!plan.geometry.points) previous_array_end = end;
      RF_COUNT(range_repeats, 1);
    }
    ++frame_draws;
    ++anchor_rows;
    RF_COUNT(logical_draws, 1);
    if (backoff) --backoff;
    if (pending) {
      if (vertex.len != pending->stride) return RF_INVALID_ABI;
      Append(vertex);
    } else {
      auto& plan = *ordinary_template;
      const bool clean_triangles =
          !d.vertex_changed && !plan.geometry.index && d.count % 3 == 0 &&
          plan.geometry.topology == WGPUPrimitiveTopology_TriangleList;
      if (!clean_triangles) FlushRange();
      if (plan.run_candidate && anchor_rows == retry_run_at) {
        // A proven streak overrides heuristic backoff. Keep the already
        // encoded prefix ordinary and move only this row and later rows.
        backoff = short_runs = 0;
        next_backoff = kFirstRunBackoff;
        auto variant = GetPipeline(*plan.program, plan.geometry, plan.raster,
                                   true, plan.sample_mask);
        if (variant) {
          FlushRange();
          plan.variant = variant;
          StartRun(std::move(plan), vertex);
          ordinary_template.reset();
          RF_COUNT(run_promoted, 1);
          return RF_OK;
        }
        // Do not poll a pending or rejected variant per fish.
        retry_run_at += std::min(retry_run_at, kMaxRunBackoff);
      }
      if (pass && active_pipeline == plan.pipeline &&
          (!d.vertex_changed ||
           !UniformPageExhausted(vertices, std::max<size_t>(16, vertex.len)))) {
        if (d.vertex_changed) {
          const auto v = VertexRow(*plan.program, vertex);
          const bool combined = plan.fragment.len && !plan.program->fragment_group;
          const auto f = combined ? last_f_slot : Slot{};
          auto group = UniformGroup(*plan.program, v, f);
          BindUniform(group, {v.offset, f.offset}, combined ? 2 : 1);
        } else {
          RF_COUNT(clean_repeats, 1);
        }
        if (clean_triangles)
          StageRange(plan.first, plan.count);
        else
          Emit(plan, 1);
      } else {
        FlushRange();
        Encode(plan, vertex, clean_triangles);
      }
    }
    return RF_OK;
  }

  void ClearStream(const RfClearPlan& clear, uint32_t mask, bool write_depth,
                   uint32_t stencil_mask) {
    if (!clear_shader) {
      clear_shader = MakeShader(kClearShader);
      auto entry = LayoutEntry(0, WGPUShaderStage_Fragment,
                               WGPUBufferBindingType_Uniform, true, 32);
      clear_layout = Layout({&entry, 1});
      auto raw = clear_layout.get();
      clear_pipeline_layout = MakePipelineLayout({&raw, 1});
    }
    const std::array key{uint32_t(current.color->format),
                         uint32_t(current.auxiliary_format()), mask,
                         uint32_t(write_depth), stencil_mask};
    auto it = clear_pipelines.find(key);
    if (it == clear_pipelines.end()) {
      auto target = WGPU_COLOR_TARGET_STATE_INIT;
      target.format = current.color->format;
      target.writeMask = mask;
      auto fragment = WGPU_FRAGMENT_STATE_INIT;
      fragment.module = clear_shader.get();
      fragment.entryPoint = Text(write_depth ? "colorDepth" : "color");
      fragment.targetCount = 1;
      fragment.targets = &target;
      auto dp = WGPU_DEPTH_STENCIL_STATE_INIT;
      dp.format = current.auxiliary_format();
      if (current.auxiliary && dp.format != WGPUTextureFormat_Stencil8) {
        dp.depthWriteEnabled =
            write_depth ? WGPUOptionalBool_True : WGPUOptionalBool_False;
        dp.depthCompare = WGPUCompareFunction_Always;
      }
      if (stencil_mask) {
        dp.stencilFront = {WGPUCompareFunction_Always, WGPUStencilOperation_Keep,
                           WGPUStencilOperation_Keep, WGPUStencilOperation_Replace};
        dp.stencilBack = dp.stencilFront;
        dp.stencilWriteMask = stencil_mask;
      }
      auto p = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
      p.layout = clear_pipeline_layout.get();
      p.vertex.module = clear_shader.get();
      p.vertex.entryPoint = Text("vertex");
      p.fragment = &fragment;
      p.depthStencil = current.auxiliary ? &dp : nullptr;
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
                      sizeof(params), alignment,
                      15 * std::max<size_t>(alignment, sizeof(params)) +
                          sizeof(params));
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
    gpu.procs().renderPassEncoderSetViewport(
        pass.get(), 0, 0, current.color->width, current.color->height, 0, 1);
    if (Scissor(clear.raster)) {
      if (stencil_mask)
        gpu.procs().renderPassEncoderSetStencilReference(pass.get(),
                                                         clear.stencil);
      gpu.procs().renderPassEncoderSetBindGroup(pass.get(), 0, g->second.get(),
                                                1, &slot.offset);
      gpu.procs().renderPassEncoderDraw(pass.get(), 3, 1, 0, 0);
      RF_COUNT(clear_quad_draws, 1);
    }
    dynamic_state.reset();
    active_pipeline = nullptr;
    active_uniform = nullptr;
    active_driver = nullptr;
    active_sampled = nullptr;
  }

  void Clear(const RfClearPlan& c) {
    Break();
    if (!c.target.width || !c.target.height) return;
    RF_COUNT(clear_alpha_only, (c.mask & kColor) && c.raster.color_mask == 8);
    const uint32_t channels = c.target.opaque ? 7 : 15;
    const uint32_t mask = c.mask & kColor ? c.raster.color_mask & channels : 0;
    const bool write_depth = c.mask & kDepth && c.target.has_depth &&
                             c.raster.flags & RF_DEPTH_WRITE;
    const uint32_t stencil_mask = c.mask & kStencil && c.target.has_stencil
                                      ? c.raster.stencil_front.write_mask & 0xff
                                      : 0;
    if (!mask && !write_depth && !stencil_mask) return;
    EnsureTarget(c.target);
    RF_COUNT(clear_color_writes, mask != 0);
    RF_COUNT(clear_depth_writes, write_depth);
    RF_COUNT(clear_stencil_writes, stencil_mask != 0);
    RF_COUNT(clear_scissored, bool(c.raster.flags & RF_SCISSOR));
    if (!(c.raster.flags & RF_SCISSOR) && (mask == channels || !mask) &&
        (stencil_mask == 0xff || !stencil_mask)) {
      std::optional<WGPUColor> color;
      if (mask)
        color = WGPUColor{c.color[0], c.color[1], c.color[2],
                          current.opaque ? 1.0 : c.color[3]};
      BeginPass(color, write_depth ? std::optional(c.depth) : std::nullopt,
                stencil_mask ? std::optional(c.stencil) : std::nullopt);
      RF_COUNT(clear_load_ops, 1);
    } else {
      ClearStream(c, mask, write_depth, stencil_mask);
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
    if (!encoder) {
      Submit();  // Retirements can follow an already-submitted draw.
      return;
    }
    EndPass();
    FlushStream(vertices, &Stats::uniform_upload_bytes);
    FlushStream(fragments, &Stats::uniform_upload_bytes);
    FlushStream(storage, &Stats::storage_upload_bytes);
    FlushStream(clears, &Stats::clear_upload_bytes);
    // Each clear owns its range through submit. Keep page zero for subsequent
    // batches; extra pages follow the same covering fence as transient data.
    if (clears.pages.size() > 1) {
      for (size_t i = 1; i < clears.pages.size(); ++i) {
        auto& page = clears.pages[i];
        clear_groups.erase(i);
        Retire(std::move(page.gpu), page.staging.size());
      }
      clears.pages.resize(1);
    }
    Submit();
    last_v_program = last_f_program = nullptr;
  }
  void Flush() {
    Break();
    CollectDisplaced();
    const bool had_draws = frame_draws != 0 || encoder;
    FlushEncoded();
    if (had_draws) {
      ++frame_serial;
      prior_draws = std::exchange(frame_draws, 0);
      short_runs = backoff = 0;
      next_backoff = kFirstRunBackoff;
    }
  }
  uint32_t Barrier(uint32_t reason) {
    if (reason == RF_DISCARD) {
      pending_range_count = 0;
      pending.reset();
      pending_both.reset();
      ordinary_template.reset();
      previous_geometry.reset();
      CollectDisplaced();
      ResetSampledResult();
      last_sampled.clear();
      previous_f_program = nullptr;
      return RF_OK;
    }
    if (reason == RF_BREAK) {
      Break();
      CollectDisplaced();
    }
    if (reason == RF_FLUSH || reason == RF_FINISH || reason == RF_RESIZE) {
      gpu.Poll();
      if (gpu.Lost()) return RF_DEVICE_FAILED;
      Flush();
      previous_geometry.reset();
    }
    if (reason == RF_RESIZE) {
      if (current.color == &default_color) current = {};
      RetireImage(default_color);
      RetireImage(default_auxiliary);
      default_target = {};
    }
    if (reason == RF_FINISH) {
      gpu.Finish();
      Reap(true, true);
      gpu.Poll();
      if (gpu.Lost()) return RF_DEVICE_FAILED;
    }
    return RF_OK;
  }
  void Read(const RfReadPlan& r, uint8_t* bytes, size_t size) {
    const uint64_t row_bytes = uint64_t(r.width) * 4;
    if (r.required_bytes != size || r.destination_offset != 0 ||
        r.destination_stride != row_bytes ||
        row_bytes * r.height != size ||
        uint64_t(r.x) + r.width > r.target.width ||
        uint64_t(r.y) + r.height > r.target.height)
      throw std::runtime_error("native readback size mismatch");
    if (!r.width || !r.height) return;
    Break();
    CollectDisplaced();
    EnsureTarget(r.target);
    if (!current.color->initialized) BeginPass();
    EndPass();
    const size_t row = row_bytes, pitch = Align(row, 256);
    auto staging = MakeBuffer(
        pitch * r.height, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    auto source = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    source.texture = current.color->texture.get();
    // The shared ANGLE WGSL renders GL y=0 into Dawn row zero.
    source.mipLevel = current.color->level;
    source.origin = {r.x, r.y, current.color->layer};
    auto dest = WGPU_TEXEL_COPY_BUFFER_INFO_INIT;
    dest.buffer = staging.get();
    dest.layout.bytesPerRow = pitch;
    dest.layout.rowsPerImage = r.height;
    WGPUExtent3D extent{r.width, r.height, 1};
    gpu.procs().commandEncoderCopyTextureToBuffer(EncoderForWork(), &source,
                                                  &dest, &extent);
    RF_COUNT(copies, 1);
    Flush();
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
    if (r.target.opaque)
      for (size_t i = 3; i < size; i += 4) bytes[i] = 255;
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

Host::Host(Device& d, Config config)
    : state_(std::make_unique<State>(d, config)) {}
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
  return {rf_native_abi_version(),
          sizeof(RfExecutorV1),
          state_.get(),
          [](void* h, const RfDrawPlan* plan) -> RfStatus {
            auto& s = *static_cast<State*>(h);
            return s.Guard([&] {
              auto result = s.Draw(*plan);
              s.CollectDisplaced();
              return result;
            });
          },
          [](void* h, const RfRepeatDraw* plan) -> RfStatus {
            auto& s = *static_cast<State*>(h);
            return s.Guard([&] { return s.Repeat(*plan); });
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
          },
          [](void* h, const RfResourceOp* op) -> RfStatus {
            auto& s = *static_cast<State*>(h);
            return s.Guard([&] { return s.Resource(*op); });
          }};
}
}  // namespace refral
