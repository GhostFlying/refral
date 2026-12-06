#include "image-codec.h"

#include <CoreFoundation/CoreFoundation.h>
#include <ImageIO/ImageIO.h>

#include <algorithm>
#include <csetjmp>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <stdexcept>

#include "jpeglib.h"
#include "modules/skcms/skcms.h"

namespace refral {
namespace {
struct JpegError {
  jpeg_error_mgr base;
  std::jmp_buf jump;
  char message[JMSG_LENGTH_MAX]{};
};

struct JpegFrame {
  jpeg_decompress_struct jpeg{};
  JpegError error{};
  JOCTET* icc = nullptr;
  DecodedImage data{};

  ~JpegFrame() {
    jpeg_destroy_decompress(&jpeg);
    std::free(icc);
  }
};

int Orientation(std::span<const uint8_t> bytes) {
  const auto data = CFDataCreateWithBytesNoCopy(
      kCFAllocatorDefault, bytes.data(), bytes.size(), kCFAllocatorNull);
  if (!data) return 1;
  const auto source = CGImageSourceCreateWithData(data, nullptr);
  CFRelease(data);
  if (!source) return 1;
  const auto properties =
      CGImageSourceCopyPropertiesAtIndex(source, 0, nullptr);
  CFRelease(source);
  if (!properties) return 1;
  const auto value = static_cast<CFNumberRef>(
      CFDictionaryGetValue(properties, kCGImagePropertyOrientation));
  int result = 1;
  if (value && CFGetTypeID(value) == CFNumberGetTypeID())
    CFNumberGetValue(value, kCFNumberIntType, &result);
  CFRelease(properties);
  return result;
}

void Orient(std::vector<uint8_t>& rgba, uint32_t w, uint32_t h,
            int orientation) {
  if (rgba.empty() || orientation < 2 || orientation > 8) return;
  std::vector<uint8_t> output(rgba.size());
  for (uint32_t y = 0; y < h; ++y) {
    for (uint32_t x = 0; x < w; ++x) {
      uint32_t dx = x, dy = y;
      switch (orientation) {
        case 2: dx = w - 1 - x; break;
        case 3: dx = w - 1 - x; dy = h - 1 - y; break;
        case 4: dy = h - 1 - y; break;
        case 5: dx = y; dy = x; break;
        case 6: dx = h - 1 - y; dy = x; break;
        case 7: dx = h - 1 - y; dy = w - 1 - x; break;
        case 8: dx = y; dy = w - 1 - x; break;
      }
      std::copy_n(rgba.data() + 4 * (size_t(y) * w + x), 4,
                  output.data() + 4 * (size_t(dy) * (orientation >= 5 ? h : w) + dx));
    }
  }
  rgba = std::move(output);
}
}  // namespace

std::vector<uint8_t> ConvertImageProfile(std::span<const uint8_t> rgba,
                                         std::span<const uint8_t> icc) {
  skcms_ICCProfile profile;
  if (icc.empty() || !skcms_Parse(icc.data(), icc.size(), &profile) ||
      skcms_ApproximatelyEqualProfiles(&profile, skcms_sRGB_profile()))
    return {};
  std::vector<uint8_t> output(rgba.size());
  if (!skcms_Transform(rgba.data(), skcms_PixelFormat_RGBA_8888,
                       skcms_AlphaFormat_Unpremul, &profile, output.data(),
                       skcms_PixelFormat_RGBA_8888, skcms_AlphaFormat_Unpremul,
                       skcms_sRGB_profile(), rgba.size() / 4))
    return {};
  return output;
}

DecodedImage DecodeJpeg(std::span<const uint8_t> encoded) {
  if (encoded.size() < 2 || encoded[0] != 0xff || encoded[1] != 0xd8)
    throw std::invalid_argument("expected JPEG bytes");
  auto frame = std::make_unique<JpegFrame>();
  auto& jpeg = frame->jpeg;
  jpeg.err = jpeg_std_error(&frame->error.base);
  jpeg.err->error_exit = [](j_common_ptr common) {
    auto* error = reinterpret_cast<JpegError*>(common->err);
    common->err->format_message(common, error->message);
    std::longjmp(error->jump, 1);
  };
  jpeg.err->output_message = [](j_common_ptr) {};
  if (setjmp(frame->error.jump))
    throw std::runtime_error(frame->error.message);
  jpeg_create_decompress(&jpeg);
  jpeg_save_markers(&jpeg, JPEG_APP0 + 2, 0xffff);
  jpeg_mem_src(&jpeg, encoded.data(), encoded.size());
  jpeg_read_header(&jpeg, TRUE);
  if (jpeg.jpeg_color_space != JCS_GRAYSCALE &&
      jpeg.jpeg_color_space != JCS_YCbCr && jpeg.jpeg_color_space != JCS_RGB)
    throw std::invalid_argument("only grayscale and RGB JPEG images are supported");
  if (!jpeg.image_width || !jpeg.image_height || jpeg.image_width > 16384 ||
      jpeg.image_height > 16384 ||
      uint64_t(jpeg.image_width) * jpeg.image_height > (64u << 20))
    throw std::invalid_argument("invalid JPEG dimensions");
  jpeg.out_color_space = JCS_EXT_RGBA;
  jpeg.dct_method = JDCT_ISLOW;
  jpeg.do_fancy_upsampling = TRUE;
  jpeg_start_decompress(&jpeg);
  auto& data = frame->data;
  data.width = jpeg.output_width;
  data.height = jpeg.output_height;
  const size_t row_bytes = size_t(data.width) * 4;
  data.rgba.resize(row_bytes * data.height);
  while (jpeg.output_scanline < data.height) {
    JSAMPROW row = data.rgba.data() + row_bytes * jpeg.output_scanline;
    if (jpeg_read_scanlines(&jpeg, &row, 1) != 1)
      throw std::runtime_error("incomplete JPEG scanlines");
  }
  unsigned int icc_bytes = 0;
  const bool has_profile = jpeg_read_icc_profile(&jpeg, &frame->icc, &icc_bytes);
  jpeg_finish_decompress(&jpeg);
  if (has_profile)
    data.srgb = ConvertImageProfile(data.rgba, {frame->icc, icc_bytes});
  const int orientation = Orientation(encoded);
  Orient(data.rgba, data.width, data.height, orientation);
  Orient(data.srgb, data.width, data.height, orientation);
  if (orientation >= 5 && orientation <= 8) std::swap(data.width, data.height);
  return std::move(data);
}
}  // namespace refral
