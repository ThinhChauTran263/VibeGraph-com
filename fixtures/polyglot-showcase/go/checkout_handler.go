package checkout

import "net/http"

type DispatchService struct {
	sink EventSink
}

func NewDispatchService(sink EventSink) *DispatchService {
	return &DispatchService{sink: sink}
}

func (d *DispatchService) DispatchAll(events []OrderEvent) ([]string, error) {
	if err := validateEvents(events); err != nil {
		return nil, err
	}
	deliver := func(ev OrderEvent) (string, error) {
		return d.sink.Publish(ev)
	}
	out := make([]string, 0, len(events))
	for _, ev := range events {
		id, err := deliver(ev)
		if err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, nil
}

func validateEvents(events []OrderEvent) error {
	if len(events) == 0 {
		panic("cannot dispatch empty OrderEvent slice")
	}
	return nil
}

func RegisterGoRoutes(mux *http.ServeMux, svc *DispatchService) {
	mux.HandleFunc("/api/go/dispatch", func(w http.ResponseWriter, r *http.Request) {
		_, _ = svc.DispatchAll([]OrderEvent{{OrderID: "ord_1", AmountCents: 500}})
		w.WriteHeader(http.StatusAccepted)
	})
}
