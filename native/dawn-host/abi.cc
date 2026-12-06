#include <array>
#include <stdexcept>
#include <type_traits>

#include "host.h"

namespace refral {
#define RF_LAYOUT(T) sizeof(T), alignof(T)
#define RF_OFFSET(T, f) offsetof(T, f)
#define RF_TYPE(T)                             \
  static_assert(std::is_standard_layout_v<T>); \
  static_assert(std::is_trivially_copyable_v<T>)
RF_TYPE(RfValue);
RF_TYPE(RfDrawPlan);
RF_TYPE(RfExecutorV1);
static_assert(sizeof(RfBytes) == 16 && sizeof(RfHandle) == 16);
static_assert(offsetof(RfDrawPlan, index_offset) % alignof(uint64_t) == 0);
static_assert(offsetof(RfVariable, vertex_offset) % alignof(uint64_t) == 0);
static_assert(sizeof(RfContextOptions) == 32);

void CheckAbi() {
  constexpr uint32_t expected[] = {
      RF_LAYOUT(RfBytes),
      RF_OFFSET(RfBytes, data),
      RF_OFFSET(RfBytes, len),
      RF_LAYOUT(RfHandle),
      RF_OFFSET(RfHandle, kind),
      RF_OFFSET(RfHandle, context_id),
      RF_OFFSET(RfHandle, slot),
      RF_OFFSET(RfHandle, generation),
      RF_LAYOUT(RfValue),
      RF_OFFSET(RfValue, tag),
      RF_OFFSET(RfValue, aux),
      RF_OFFSET(RfValue, number),
      RF_OFFSET(RfValue, handle),
      RF_OFFSET(RfValue, data),
      RF_OFFSET(RfValue, len),
      RF_LAYOUT(RfBuffer),
      RF_OFFSET(RfBuffer, handle),
      RF_OFFSET(RfBuffer, storage_generation),
      RF_OFFSET(RfBuffer, content_version),
      RF_OFFSET(RfBuffer, bytes),
      RF_LAYOUT(RfAttribute),
      RF_OFFSET(RfAttribute, buffer),
      RF_OFFSET(RfAttribute, offset),
      RF_OFFSET(RfAttribute, location),
      RF_OFFSET(RfAttribute, shader_type),
      RF_OFFSET(RfAttribute, size),
      RF_OFFSET(RfAttribute, type),
      RF_OFFSET(RfAttribute, normalized),
      RF_OFFSET(RfAttribute, stride),
      RF_OFFSET(RfAttribute, constant),
      RF_LAYOUT(RfRaster),
      RF_OFFSET(RfRaster, viewport),
      RF_OFFSET(RfRaster, scissor),
      RF_OFFSET(RfRaster, flags),
      RF_OFFSET(RfRaster, color_mask),
      RF_OFFSET(RfRaster, depth_func),
      RF_OFFSET(RfRaster, cull_face),
      RF_OFFSET(RfRaster, front_face),
      RF_OFFSET(RfRaster, depth_range),
      RF_OFFSET(RfRaster, blend_color),
      RF_OFFSET(RfRaster, blend_src_rgb),
      RF_OFFSET(RfRaster, blend_dst_rgb),
      RF_OFFSET(RfRaster, blend_src_alpha),
      RF_OFFSET(RfRaster, blend_dst_alpha),
      RF_OFFSET(RfRaster, blend_equation_rgb),
      RF_OFFSET(RfRaster, blend_equation_alpha),
      RF_OFFSET(RfRaster, polygon_offset_factor),
      RF_OFFSET(RfRaster, polygon_offset_units),
      RF_LAYOUT(RfTarget),
      RF_OFFSET(RfTarget, width),
      RF_OFFSET(RfTarget, height),
      RF_OFFSET(RfTarget, is_default),
      RF_OFFSET(RfTarget, has_depth),
      RF_OFFSET(RfTarget, opaque),
      RF_LAYOUT(RfDrawPlan),
      RF_OFFSET(RfDrawPlan, raster),
      RF_OFFSET(RfDrawPlan, target),
      RF_OFFSET(RfDrawPlan, program),
      RF_OFFSET(RfDrawPlan, link_generation),
      RF_OFFSET(RfDrawPlan, fragment_version),
      RF_OFFSET(RfDrawPlan, artifact),
      RF_OFFSET(RfDrawPlan, mode),
      RF_OFFSET(RfDrawPlan, first),
      RF_OFFSET(RfDrawPlan, count),
      RF_OFFSET(RfDrawPlan, vertex_count),
      RF_OFFSET(RfDrawPlan, index_type),
      RF_OFFSET(RfDrawPlan, index_offset),
      RF_OFFSET(RfDrawPlan, index),
      RF_OFFSET(RfDrawPlan, attributes),
      RF_OFFSET(RfDrawPlan, attribute_count),
      RF_OFFSET(RfDrawPlan, vertex),
      RF_OFFSET(RfDrawPlan, fragment),
      RF_LAYOUT(RfClearPlan),
      RF_OFFSET(RfClearPlan, raster),
      RF_OFFSET(RfClearPlan, target),
      RF_OFFSET(RfClearPlan, mask),
      RF_OFFSET(RfClearPlan, color),
      RF_OFFSET(RfClearPlan, depth),
      RF_LAYOUT(RfReadPlan),
      RF_OFFSET(RfReadPlan, target),
      RF_OFFSET(RfReadPlan, x),
      RF_OFFSET(RfReadPlan, y),
      RF_OFFSET(RfReadPlan, width),
      RF_OFFSET(RfReadPlan, height),
      RF_OFFSET(RfReadPlan, destination_offset),
      RF_OFFSET(RfReadPlan, destination_stride),
      RF_OFFSET(RfReadPlan, required_bytes),
      RF_LAYOUT(RfVariable),
      RF_OFFSET(RfVariable, name),
      RF_OFFSET(RfVariable, type),
      RF_OFFSET(RfVariable, size),
      RF_OFFSET(RfVariable, location),
      RF_OFFSET(RfVariable, vertex_offset),
      RF_OFFSET(RfVariable, fragment_offset),
      RF_OFFSET(RfVariable, array_stride),
      RF_OFFSET(RfVariable, matrix_stride),
      RF_LAYOUT(RfLayout),
      RF_OFFSET(RfLayout, attributes),
      RF_OFFSET(RfLayout, uniforms),
      RF_OFFSET(RfLayout, attribute_count),
      RF_OFFSET(RfLayout, uniform_count),
      RF_OFFSET(RfLayout, vertex_bytes),
      RF_OFFSET(RfLayout, fragment_bytes),
      RF_LAYOUT(RfExecutorV1),
      RF_OFFSET(RfExecutorV1, abi_version),
      RF_OFFSET(RfExecutorV1, struct_bytes),
      RF_OFFSET(RfExecutorV1, host),
      RF_OFFSET(RfExecutorV1, accept_draw),
      RF_OFFSET(RfExecutorV1, accept_repeat),
      RF_OFFSET(RfExecutorV1, accept_clear),
      RF_OFFSET(RfExecutorV1, barrier),
      RF_OFFSET(RfExecutorV1, read),
      RF_LAYOUT(RfContextOptions),
      RF_OFFSET(RfContextOptions, context_id),
      RF_OFFSET(RfContextOptions, width),
      RF_OFFSET(RfContextOptions, height),
      RF_OFFSET(RfContextOptions, alpha),
      RF_OFFSET(RfContextOptions, depth),
      RF_OFFSET(RfContextOptions, attribute_limit),
      RF_OFFSET(RfContextOptions, buffer_limit),
  };
  std::array<uint32_t, std::size(expected)> actual{};
  if (rf_native_abi_version() != 1 ||
      rf_native_layout(actual.data(), actual.size()) != actual.size() ||
      !std::equal(actual.begin(), actual.end(), std::begin(expected)))
    throw std::runtime_error(
        "Rust/Dawn ABI size, alignment or offset mismatch");
}
}  // namespace refral
