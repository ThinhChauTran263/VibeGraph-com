package checkout

import (
	"errors"
	"fmt"
)

type OrderEvent struct {
	OrderID     string
	AmountCents int64
}

type EventSink interface {
	Publish(ev OrderEvent) (string, error)
	Ack(deliveryID string) bool
}

type WebhookSink struct {
	Endpoint string
}

func NewWebhookSink(endpoint string) *WebhookSink {
	return &WebhookSink{Endpoint: endpoint}
}

func (w *WebhookSink) Publish(ev OrderEvent) (string, error) {
	if ev.AmountCents <= 0 {
		return "", errors.New("order event amount must be positive")
	}
	sig := w.signPayload(ev)
	return fmt.Sprintf("dlv_%s_%s", ev.OrderID, sig), nil
}

func (w *WebhookSink) Ack(deliveryID string) bool {
	return len(deliveryID) > 4
}

func (w *WebhookSink) signPayload(ev OrderEvent) string {
	return fmt.Sprintf("%x", ev.AmountCents*17)
}
