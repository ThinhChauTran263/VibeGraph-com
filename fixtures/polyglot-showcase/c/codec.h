#ifndef SHOWCASE_CODEC_H
#define SHOWCASE_CODEC_H

#include <stddef.h>
#include <stdint.h>

typedef struct PaymentFrame {
    uint32_t merchant_id;
    int64_t amount_cents;
} PaymentFrame;

typedef struct CodecOps {
    int (*encode)(const PaymentFrame *frame, uint8_t *out_buf, size_t cap);
    int (*validate)(const PaymentFrame *frame);
} CodecOps;

int encode_tlv_frame(const PaymentFrame *frame, uint8_t *out_buf, size_t cap);
int validate_payment_frame(const PaymentFrame *frame);
CodecOps default_tlv_codec(void);

#endif
