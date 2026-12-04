#include "codec.h"

typedef int (*RouteHandlerFn)(const PaymentFrame *frames, size_t count);

static int apply_batch(const PaymentFrame *frames, size_t count, int (*fn)(const PaymentFrame *, uint8_t *, size_t)) {
    uint8_t scratch[16];
    int total_bytes = 0;
    for (size_t i = 0; i < count; ++i) {
        int written = fn(&frames[i], scratch, sizeof(scratch));
        if (written < 0) {
            return -1;
        }
        total_bytes += written;
    }
    return total_bytes;
}

int handle_frame_post(const PaymentFrame *frames, size_t count) {
    CodecOps ops = default_tlv_codec();
    if (count == 0) {
        return -1;
    }
    return apply_batch(frames, count, encode_tlv_frame) + (ops.validate(&frames[0]) == 0 ? 0 : -1);
}

void register_c_http_routes(void (*mount)(const char *method, const char *path, RouteHandlerFn handler)) {
    mount("POST", "/api/c/frames/encode", handle_frame_post);
}
