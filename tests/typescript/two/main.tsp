import "@typespec/http";
import "@typespec/events";
import "@typespec/streams";
import "@typespec/sse";

using Http;
using Events;
using SSE;

/** Two services that follow one stream of events: the union is written once. */
namespace Common {
  @events
  union Ev {
    @contentType("text/plain") tick: int32,
    note: string,
  }
}

@service(#{ title: "A" })
namespace A {
  @route("/a/events") @get op a_events(): SSEStream<Common.Ev>;
}

@service(#{ title: "B" })
namespace B {
  @route("/b/events") @get op b_events(): SSEStream<Common.Ev>;
}
