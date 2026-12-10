#ifndef REFRAL_DAWN_HOST_HOST_H_
#define REFRAL_DAWN_HOST_HOST_H_

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "device.h"
#include "refral_native.h"

namespace refral {
enum class RunPolicy {
  kAuto,
  kOrdinary,
  kPending,
  kRejected,
  kReady,
  kTwoStage,
  kAutoTwoStage
};

struct SampledElement {
  uint32_t type, sampler_binding, texture_binding;
};

struct Executable {
  std::string vertex, fragment, vertex_entry, fragment_entry, run, run_entry;
  std::string both_vertex, both_vertex_entry, run_fragment, run_fragment_entry;
  uint32_t v_bytes = 0, f_bytes = 0, driver_bytes = 0, run_stride = 0;
  uint32_t both_stride = 0, run_f_stride = 0, run_locations = 0, run_variables = 0;
  std::optional<bool> fragment_uses_implicit_gradients;
  std::vector<SampledElement> sampled;
};

// clang-format off
#define RF_COUNTERS(X)                        \
  X(logical_draws)                            \
  X(physical_draws)                           \
  X(first_instance_draws)                     \
  X(fused_rows)                               \
  X(run_pending)                              \
  X(run_rejected)                             \
  X(run_suppressed)                           \
  X(run_derivative_denied)                    \
  X(two_stage_rows)                           \
  X(two_stage_fallback_rows)                  \
  X(run_promoted)                             \
  X(vertex_binds)                             \
  X(index_binds)                              \
  X(slot0_binds)                              \
  X(slot1_binds)                              \
  X(slot3_binds)                              \
  X(driver_binds)                             \
  X(passes)                                   \
  X(offscreen_passes)                         \
  X(offscreen_draws)                          \
  X(offscreen_cube_face_draws)                \
  X(offscreen_writes)                         \
  X(offscreen_target_hits)                    \
  X(offscreen_target_allocations)             \
  X(offscreen_target_evictions)               \
  X(attachment_view_hits)                    \
  X(attachment_view_allocations)             \
  X(attachment_view_evictions)               \
  X(renderbuffer_allocations)                 \
  X(renderbuffer_retirements)                \
  X(clear_load_ops)                           \
  X(clear_quad_draws)                         \
  X(clear_color_writes)                       \
  X(clear_depth_writes)                       \
  X(clear_stencil_writes)                     \
  X(clear_alpha_only)                         \
  X(clear_scissored)                          \
  X(vertex_uniform_bytes)                     \
  X(fragment_uniform_bytes)                   \
  X(vertex_uniform_reuses)                    \
  X(fragment_uniform_reuses)                  \
  X(uniform_upload_bytes)                     \
  X(storage_upload_bytes)                     \
  X(geometry_upload_bytes)                    \
  X(clear_upload_bytes)                       \
  X(texture_upload_bytes)                     \
  X(mip_generated_bytes)                       \
  X(queue_writes)                             \
  X(submissions)                              \
  X(buffers)                                  \
  X(texture_allocations)                      \
  X(live_texture_bytes)                       \
  X(peak_texture_bytes)                       \
  X(retired_texture_bytes)                    \
  X(peak_retired_texture_bytes)               \
  X(texture_views)                             \
  X(sampled_2d_views)                          \
  X(sampled_cube_views)                        \
  X(sampled_chain_hits)                       \
  X(sampled_chain_allocations)                \
  X(sampled_chain_evictions)                  \
  X(sampled_chain_invalidations)              \
  X(sampled_chain_refreshes)                  \
  X(sampler_allocations)                       \
  X(sampled_group_allocations)                 \
  X(sampled_group_last_hits)                   \
  X(sampled_group_lru_hits)                    \
  X(sampled_group_evictions)                   \
  X(sampled_group_invalidations)              \
  X(sampled_group_refreshes)                  \
  X(groups)                                   \
  X(pipelines)                                \
  X(geometry_adjacent_hits)                   \
  X(range_repeats)                            \
  X(range_prefix_misses)                      \
  X(clean_repeats)                            \
  X(copies)                                   \
  X(texture_to_texture_copies)                 \
  X(framebuffer_copy_ops)                     \
  X(fences)                                   \
  X(retired_views)                            \
  X(retired_bytes)                            \
  X(peak_retired_bytes)
// clang-format on

struct Stats {
#define RF_FIELD(name) uint64_t name = 0;
  RF_COUNTERS(RF_FIELD)
#undef RF_FIELD
};

class Host {
 public:
  struct Config {
    RunPolicy policy = RunPolicy::kAuto;
    bool audit = false;
    bool allow_implicit_gradient_draw_runs = false;
    bool separate_implicit_gradient_draw_runs = false;
  };
  Host(Device& device, Config config);
  ~Host();
  Host(const Host&) = delete;
  Host& operator=(const Host&) = delete;
  RfExecutorV1 Executor();
  void Install(uint32_t id, Executable executable);
  void Release(uint32_t id);
  const Stats& stats() const;
  const std::string& error() const;

 private:
  struct State;
  std::unique_ptr<State> state_;
};
void CheckAbi();
}  // namespace refral
#endif
