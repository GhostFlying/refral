#ifndef REFRAL_DAWN_HOST_HOST_H_
#define REFRAL_DAWN_HOST_HOST_H_

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "device.h"
#include "refral_native.h"

namespace refral {
enum class RunPolicy { kAuto, kOrdinary, kPending, kRejected, kReady };

struct SampledElement {
  uint32_t type, sampler_binding, texture_binding;
};

struct Executable {
  std::string vertex, fragment, vertex_entry, fragment_entry, run, run_entry;
  uint32_t v_bytes = 0, f_bytes = 0, driver_bytes = 0, run_stride = 0;
  std::vector<SampledElement> sampled;
};

// clang-format off
#define RF_COUNTERS(X)                        \
  X(logical_draws)                            \
  X(physical_draws)                           \
  X(fused_rows)                               \
  X(run_pending)                              \
  X(run_rejected)                             \
  X(run_suppressed)                           \
  X(run_promoted)                             \
  X(vertex_binds)                             \
  X(index_binds)                              \
  X(slot0_binds)                              \
  X(slot1_binds)                              \
  X(driver_binds)                             \
  X(passes)                                   \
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
  X(sampler_allocations)                       \
  X(sampled_group_allocations)                 \
  X(sampled_group_last_hits)                   \
  X(sampled_group_lru_hits)                    \
  X(sampled_group_evictions)                   \
  X(groups)                                   \
  X(pipelines)                                \
  X(copies)                                   \
  X(fences)                                   \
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
  Host(Device& device, RunPolicy policy, bool audit);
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
