use std::{collections::HashMap, rc::Rc};

use crate::{
    local_onestore::{
        file_node::{FileNodeData, file_node::RevisionManifestListStartFND},
        file_structure::FileNodeDataIterator,
        objects::{parse_context::ParseContext, revision::Revision},
    },
    shared::exguid::ExGuid,
};
use parser_utils::{
    errors::{ErrorKind, Result},
    log_warn,
};

#[derive(Debug)]
pub struct RevisionManifestList {
    pub revisions: Vec<Rc<Revision>>,
}

impl RevisionManifestList {
    pub fn try_parse(
        iterator: &mut FileNodeDataIterator,
        context: &ParseContext,
    ) -> Result<Option<Self>> {
        let next = iterator.peek();

        match next {
            Some(FileNodeData::RevisionManifestListStartFND(list_reference)) => {
                iterator.next();
                Ok(Some(Self::parse(iterator, list_reference, context)?))
            }
            _ => Ok(None),
        }
    }

    fn parse(
        iterator: &mut FileNodeDataIterator,
        _list_reference: &RevisionManifestListStartFND,
        context: &ParseContext,
    ) -> Result<Self> {
        // Also create a temporary map to simplify revision lookup while building
        let mut revisions_map: HashMap<ExGuid, _> = HashMap::new();
        let mut all_revisions = Vec::new();
        let mut current_revision = None;

        let mut last_index = iterator.get_index();
        while let Some(current) = iterator.peek() {
            if let Some(current_id) = current_revision_id(current) {
                current_revision = Some(current_id);
            }

            match current {
                FileNodeData::RevisionManifestEndFND => {
                    break;
                }
                FileNodeData::RevisionRoleDeclarationFND(_data) => {
                    iterator.next();
                }
                FileNodeData::RevisionRoleAndContextDeclarationFND(data) => {
                    // Adds an additional (revision role, context) pair to some prior revision
                    // in the list.
                    // See [MS-ONESTORE 2.5.18](https://learn.microsoft.com/en-us/openspecs/office_file_formats/ms-onestore/4863b0e8-fe14-49bb-a634-558c747bf0b8).
                    let revision = revisions_map.get(&data.base.rid);
                    if let Some(_revision) = revision {
                        iterator.next();

                        // According to MS-ONESTORE 2.1.12, revision_role *should* always be 0x1
                        if data.base.revision_role != 0x1 {
                            // TODO: Find a test .one file that uses this and implement:
                            log_warn!(
                                "TO-DO: Apply the new role and context to the revision (role {:x})",
                                data.base.revision_role
                            );
                        }
                    } else {
                        return Err(
                            ErrorKind::MalformedOneStoreData("RevisionRoleAndContextDeclarationFND points to a non-existent revision".into()).into()
                        );
                    }
                }
                node => {
                    let revision = Revision::try_parse(iterator, context)?.ok_or_else(|| {
                        onestore_parse_error!(
                            "Unexpected node encountered in RevisionManifestList: {:?}",
                            node
                        )
                    })?;
                    let revision_ref = Rc::new(revision);
                    all_revisions.push(revision_ref.clone());
                    revisions_map.insert(revision_ref.id, revision_ref);
                }
            }

            let index = iterator.get_index();
            assert_ne!(index, last_index);
            last_index = index;
        }
        // No current revision, or it was not parsed: keep every revision in file order
        if !current_revision.is_some_and(|id| revisions_map.contains_key(&id)) {
            return Ok(RevisionManifestList {
                revisions: all_revisions,
            });
        }
        // The current revision builds only on its dependency chain, not on every earlier revision
        let mut revisions = Vec::new();
        let mut next = current_revision;
        while let Some(revision) = next.and_then(|id| revisions_map.remove(&id)) {
            next = Some(revision.parent_id);
            revisions.push(revision);
        }
        revisions.reverse();
        Ok(RevisionManifestList { revisions })
    }
}

fn current_revision_id(node: &FileNodeData) -> Option<ExGuid> {
    // Role 0x1 in the default context means "current revision"
    match node {
        // Start4, Start6 and RevisionRoleDeclarationFND always use the default context
        FileNodeData::RevisionManifestStart4FND(data) if data.revision_role == 0x1 => {
            Some(data.rid)
        }
        FileNodeData::RevisionManifestStart6FND(data) if data.revision_role == 0x1 => {
            Some(data.rid)
        }
        FileNodeData::RevisionRoleDeclarationFND(data) if data.revision_role == 0x1 => {
            Some(data.rid)
        }
        // Other contexts are used for page history
        FileNodeData::RevisionManifestStart7FND(data)
            if data.base.revision_role == 0x1 && data.gctxid.is_nil() =>
        {
            Some(data.base.rid)
        }
        FileNodeData::RevisionRoleAndContextDeclarationFND(data)
            if data.base.revision_role == 0x1 && data.gctxid.is_nil() =>
        {
            Some(data.base.rid)
        }
        _ => None,
    }
}
