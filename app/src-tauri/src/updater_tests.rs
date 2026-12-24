use super::*;
use crate::fsutil::test_dir;

#[test]
fn prereleases_sort_before_their_release() {
    let ordered = [
        "0.8.7",
        "0.9.0-alpha",
        "0.9.0-alpha.1",
        "0.9.0-beta",
        "0.9.0-rc.1",
        "0.9.0-rc.2",
        "0.9.0-rc.10",
        "0.9.0",
        "0.9.1",
        "0.10.0",
    ];
    for (index, older) in ordered.iter().enumerate() {
        assert!(!is_newer(older, older));
        for newer in &ordered[index + 1..] {
            assert!(is_newer(newer, older), "{newer} > {older}");
            assert!(!is_newer(older, newer), "{older} < {newer}");
        }
    }
    assert!(!is_newer("v0.9", "0.9.0"));
    assert!(!is_newer("0.9.0+build.2", "0.9.0"));
    assert!(is_newer("v1.0.0", "0.9.0"));
}

#[test]
fn token_downloads_use_the_asset_api() {
    let release = serde_json::json!({
        "assets": [{
            "name": "enKode_0.9.0_x64-setup.exe",
            "size": 10,
            "url": "https://api.github.com/repos/o/r/releases/assets/1",
            "browser_download_url": "https://github.com/o/r/releases/download/v0.9.0/a.exe",
        }]
    });
    let asset = find_update_asset(&assets_from_release(&release), "0.9.0").unwrap();
    let (url, headers) = asset_request(&asset, Some("secret")).unwrap();
    assert_eq!(url, "https://api.github.com/repos/o/r/releases/assets/1");
    assert_eq!(
        headers,
        [
            "Accept: application/octet-stream",
            "Authorization: Bearer secret"
        ]
    );
    let (url, headers) = asset_request(&asset, None).unwrap();
    assert_eq!(url, "https://github.com/o/r/releases/download/v0.9.0/a.exe");
    assert!(headers.is_empty());
}

#[test]
fn checksum_check_returns_the_hash_and_catches_changes() {
    let dir = test_dir("checksum");
    let installer = dir.join("setup.exe");
    let checksums = dir.join(CHECKSUM_ASSET);
    fs::write(&installer, b"installer").unwrap();
    let hash = sha256_of(&installer).unwrap();
    fs::write(&checksums, format!("{} *setup.exe\n", hash.to_uppercase())).unwrap();
    assert_eq!(
        verify_checksum(&installer, &checksums, "setup.exe"),
        Ok(hash)
    );
    fs::write(&installer, b"changed").unwrap();
    assert!(verify_checksum(&installer, &checksums, "setup.exe").is_err());
    let _ = fs::remove_dir_all(dir);
}
