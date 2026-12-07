use crate::onestore::object::Object;
use crate::{one::property_set::PropertySetId, shared::file_data_ref::FileBlob};
use parser_utils::errors::Result;

/// An embedded file data container.
///
/// See [\[MS-ONE\] 2.2.59].
///
/// [\[MS-ONE\] 2.2.59]: https://docs.microsoft.com/en-us/openspecs/office_file_formats/ms-one/e2a23dc5-75a5-407f-b5ff-d3412379fa7b
#[derive(Debug)]
pub(crate) struct Data(pub(crate) FileBlob);

impl Data {
    pub(crate) fn into_value(self) -> FileBlob {
        self.0
    }
}

pub(crate) fn parse(object: &Object) -> Result<Data> {
    if object.id() != PropertySetId::EmbeddedFileContainer.as_jcid() {
        return Err(unexpected_object_type_error!(object.id().0).into());
    }

    let data = match object.file_data.clone() {
        Some(data) => data.load()?,
        // OneDrive copies sometimes keep the container without its bytes.
        // Treat that as an empty file so the rest of the page still imports.
        None => FileBlob::default(),
    };

    Ok(Data(data))
}

#[cfg(test)]
mod test {
    use std::io::Read;

    use super::*;

    #[test]
    fn should_parse_container_without_file_data_as_empty_file() {
        let object = Object {
            jc_id: PropertySetId::EmbeddedFileContainer.as_jcid(),
            file_data: None,
            ..Object::fallback()
        };

        let blob = parse(&object).unwrap().into_value();
        assert_eq!(blob.len(), 0);

        let mut data = Vec::new();
        blob.read().unwrap().read_to_end(&mut data).unwrap();
        assert!(data.is_empty());
    }
}
