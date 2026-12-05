// The generated client against the real axum pet store of examples/pets: `just typescript-server` starts it and sets SERVER.
import { expect, test } from "bun:test";
import { RefusedError, createApi, createPet, deletePet, getPet, isGetPetRefusal, listPets, petEvents, touchPet, whoami } from "../generated/typescript/client.js";

const base = process.env["SERVER"];

test.skipIf(!base)("every operation, against the server the Rust emitter wrote", async () => {
  const client = createApi(base!);

  const created = await createPet(client, { body: { name: "Rex", species: "dog", age: 3, tags: ["good", "big"], price: 12.5 } });
  expect(created.status).toBe(201);
  expect(created.headers.location).toBe(`/pets/${created.body.id}`);
  const id = created.body.id;

  expect((await getPet(client, { id, requestId: "r-1" })).name).toBe("Rex");

  const page = await listPets(client, { species: "dog", tag: ["good"], ids: [id], limit: 10 });
  expect(page.pets.map((pet) => pet.id)).toContain(id);

  const missing = await getPet(client, { id: "nope" }).catch((error: unknown) => error);
  expect(missing).toBeInstanceOf(RefusedError);
  if (!isGetPetRefusal(missing)) throw new Error("not the refusal of getPet");
  expect(missing.refusal).toEqual({ status: 404, body: { code: "not_found", message: "no pet \"nope\"" } });

  expect(await whoami(client, { session: "s1", theme: "dark" })).toEqual({ session: "s1", theme: "dark" });

  expect((await touchPet(client, { id, body: { text: "hi" } })).tags).toContain("note:hi");
  expect((await touchPet(client, { id })).id).toBe(id);

  const events = [];
  for await (const event of await petEvents(client, { id })) events.push(event);
  expect(events.map((event) => event.event)).toEqual(["changed", "gone"]);
  expect(events[1]).toEqual({ event: "gone", data: "end of the example feed" });

  expect(await deletePet(client, { id })).toBeUndefined();
  await expect(getPet(client, { id })).rejects.toBeInstanceOf(RefusedError);
});
