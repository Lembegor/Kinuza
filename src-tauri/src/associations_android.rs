//! Android learns which links and files Kinuza opens from the manifest, so there is nothing to register at run time.

use anyhow::Result;
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssociationStatus {
    pub enabled: bool,
    pub overridden_by_windows: bool,
}

pub fn status() -> AssociationStatus {
    AssociationStatus { enabled: true, overridden_by_windows: false }
}

pub fn enable() -> Result<()> {
    Ok(())
}

pub fn disable() -> Result<()> {
    Ok(())
}
