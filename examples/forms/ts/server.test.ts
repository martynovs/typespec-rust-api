// The generated client against the real axum server of examples/forms: what the TypeScript writer of a form and of a file sends, as the
// generated Rust reader takes it. `just typescript-server` starts the server and sets SERVER.
import { expect, test } from "bun:test";
import { FormsClient, RequestError, createApi, storeFile, storeImage, submitForm } from "../generated/typescript/client.js";

const base = process.env["SERVER"];
const bytes = (...values: number[]) => new Uint8Array(values);
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

test.skipIf(!base)("a form of text, JSON and files is read back as it was written", async () => {
  const client = createApi(base!);
  const doc = [37, 80, 68, 70, 0, 255, 13, 10, 45, 45];   // bytes of no text, with a line break and dashes in them
  const summary = await submitForm(client, {
    id: "i-1",
    body: {
      title: "a \"quoted\" title\r\nsecond line",
      count: -7,
      meta: { tags: ["x", "y"] },
      doc: { data: bytes(...doc), filename: "na\"me.pdf", contentType: "application/pdf" },
      photos: [
        { data: bytes(1), filename: "one.png", contentType: "image/png" },
        { data: bytes(2, 2), filename: "two.jpg", contentType: "image/jpeg" },
      ],
      avatar: new File([bytes(9, 9, 9)], "à.png", { type: "image/png" }),
      ids: ["a", "b"],
    },
  });
  expect(summary).toEqual({
    id: "i-1",
    title: "a \"quoted\" title\r\nsecond line",
    count: -7,
    meta: { tags: ["x", "y"] },
    doc: { filename: "na\"me.pdf", contentType: "application/pdf", size: doc.length, sum: sum(doc) },
    photos: [
      { filename: "one.png", contentType: "image/png", size: 1, sum: 1 },
      { filename: "two.jpg", contentType: "image/jpeg", size: 2, sum: 4 },
    ],
    avatar: { filename: "à.png", contentType: "image/png", size: 3, sum: 27 },
    ids: ["a", "b"],
  });
});

test.skipIf(!base)("a file as the body is read as the bytes it is", async () => {
  const client = createApi(base!);
  expect(await storeFile(client, { body: bytes(1, 2, 3, 250) })).toEqual({ size: 4, sum: 256 });
  expect(await storeFile(client, { body: new Blob([bytes(5, 5)]) })).toEqual({ size: 2, sum: 10 });
  expect(await storeImage(client, { body: new Blob([bytes(7)], { type: "image/png" }) })).toEqual({ size: 1, sum: 7 });
});

test.skipIf(!base)("the class does the same as the functions", async () => {
  const forms = new FormsClient(base!);
  expect(await forms.storeFile({ body: bytes(1, 2, 3, 250) })).toEqual({ size: 4, sum: 256 });
  expect(await storeImage(forms.api, { body: new Blob([bytes(7)], { type: "image/png" }) })).toEqual({ size: 1, sum: 7 });
});

test.skipIf(!base)("a form missing its parts is refused by the server on the wire, and by the client before it is sent", async () => {
  const client = createApi(base!);
  // A form with no part at all, on the wire: the server refuses it; the client would not send it (a part is missing, which it checks first).
  const response = await fetch(`${base}/form/i-1`, { method: "POST", headers: { "content-type": "multipart/form-data; boundary=x" }, body: "--x--\r\n" });
  expect(response.status).toBeGreaterThanOrEqual(400);
  await expect(submitForm(client, { id: "i-1", body: { title: "t" } as never })).rejects.toBeInstanceOf(RequestError);
});
