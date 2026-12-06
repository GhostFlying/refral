#ifndef REFRAL_NODE_ADDON_IMAGE_CODEC_H_
#define REFRAL_NODE_ADDON_IMAGE_CODEC_H_

#include <cstdint>
#include <span>
#include <vector>

namespace refral {

struct DecodedImage {
  uint32_t width, height;
  std::vector<uint8_t> rgba, srgb;
};

DecodedImage DecodeJpeg(std::span<const uint8_t> encoded);
// An empty result means the profile was invalid or already equivalent to sRGB.
std::vector<uint8_t> ConvertImageProfile(std::span<const uint8_t> rgba,
                                         std::span<const uint8_t> profile);

}  // namespace refral
#endif
