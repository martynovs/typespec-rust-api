//! The handlers: each says what it read, so a client can be tested against them.
use crate::api::forms::{StoreFile, StoreImage, SubmitForm, store_file, store_image, submit_form};
use crate::types::{Described, Stored, Summary, UploadFile};

fn sum(contents: &[u8]) -> i32 {
    contents.iter().map(|byte| i32::from(*byte)).sum()
}

fn described(file: &UploadFile) -> Described {
    Described {
        filename: file.filename.clone(),
        content_type: file.content_type.clone(),
        size: i32::try_from(file.contents.len()).unwrap_or(i32::MAX),
        sum: sum(&file.contents),
    }
}

fn stored(contents: &[u8]) -> Stored {
    Stored {
        size: i32::try_from(contents.len()).unwrap_or(i32::MAX),
        sum: sum(contents),
    }
}

/// The node that serves the contract.
pub struct Forms;

impl SubmitForm for Forms {
    fn submit_form_handler(&self) -> Option<submit_form::Call> {
        Some(submit_form::call(|_, input| async move {
            let form = input.body;
            Ok(Summary {
                id: input.id,
                title: form.title,
                count: form.count,
                meta: form.meta,
                doc: described(&form.doc),
                photos: form.photos.iter().map(described).collect(),
                note: form.note,
                avatar: form.avatar.as_ref().map(described),
                ids: form.ids,
            })
        }))
    }
}

impl StoreFile for Forms {
    fn store_file_handler(&self) -> Option<store_file::Call> {
        Some(store_file::call(|_, input| async move {
            Ok(stored(&input.body))
        }))
    }
}

impl StoreImage for Forms {
    fn store_image_handler(&self) -> Option<store_image::Call> {
        Some(store_image::call(|_, input| async move {
            Ok(stored(&input.body))
        }))
    }
}
