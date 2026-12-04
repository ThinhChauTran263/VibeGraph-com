#include "codec.h"

static uint32_t compute_frame_crc(const PaymentFrame *frame) {
    return frame->merchant_id ^ (uint32_t)(frame->amount_cents & 0xFFFFFFFFu);
}

int validate_payment_frame(const PaymentFrame *frame) {
    if (frame == NULL || frame->amount_cents <= 0) {
        return -1;
    }
    return 0;
}

int encode_tlv_frame(const PaymentFrame *frame, uint8_t *out_buf, size_t cap) {
    if (validate_payment_frame(frame) != 0 || cap < 8 || out_buf == NULL) {
        return -1;
    }
    uint32_t crc = compute_frame_crc(frame);
    out_buf[0] = (uint8_t)(crc & 0xFFu);
    return 8;
}

CodecOps default_tlv_codec(void) {
    CodecOps ops;
    ops.encode = encode_tlv_frame;
    ops.validate = validate_payment_frame;
    return ops;
}
