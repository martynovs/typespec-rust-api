import "@typespec/http";
import "@typespec/openapi";
import "./common.tsp";

using Http;
using OpenAPI;
using Example.Contracts.Common;

// A second service in the same program: its answer is a type the first service shares, written once.
@service(#{ title: "Link revision" })
@info(#{ version: "v1" })
namespace LinkRevision;

@route("/links/{publicId}/revision")
@get
op readRevision(@path publicId: string): { @statusCode _: 200; @body body: PublicCheckoutRevisionHttpResponse };
