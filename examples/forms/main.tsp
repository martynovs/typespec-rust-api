import "@typespec/http";

using Http;

/** Files and forms, which the pet store has none of: the server says what it read, so a client can be tested against it. */
@service(#{ title: "Forms" })
namespace Forms;

/** What is said about a form. */
model Meta {
  tags: string[];
}

model ImageFile extends File<"image/png" | "image/jpeg"> {}

/** A file as the server read it. */
model Described {
  filename?: string;
  contentType?: string;

  /** How many bytes it has. */
  size: int32;

  /** The sum of its bytes, which tells two files of one size apart. */
  sum: int32;
}

/** What the server read of a form. */
model Summary {
  id: string;
  title: string;
  count: int32;
  meta: Meta;
  doc: Described;
  photos: Described[];
  note?: string;
  avatar?: Described;
  ids?: string[];
}

/** What the server read of a file that is the whole body. */
model Stored {
  size: int32;
  sum: int32;
}

@error
model Refusal {
  @statusCode _: 400;
  @body body: { message: string };
}

/** A form of text, JSON and files. */
@route("/form/{id}")
@post
op submit_form(
  @path id: string,
  @header contentType: "multipart/form-data",
  @multipartBody body: {
    title: HttpPart<string>;
    count: HttpPart<int32>;
    meta: HttpPart<Meta>;
    doc: HttpPart<File>;
    photos: HttpPart<ImageFile>[];
    note?: HttpPart<string>;
    avatar?: HttpPart<File>;
    ids?: HttpPart<string[]>;
  },
): Summary | Refusal;

/** A file of any type as the body. */
@route("/file") @post op store_file(@bodyRoot file: File): Stored;

/** An image as the body. */
@route("/image") @put op store_image(@bodyRoot image: ImageFile): Stored;
