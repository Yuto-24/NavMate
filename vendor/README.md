# Weather dependency

`jma_gpv_weather-0.9.0-py3-none-any.whl` is a local-validation-only wheel built from unmerged candidate [PR #30](https://github.com/Yuto-24/jma-gpv-weather/pull/30) at head `68f4481d1e126c2b5024a99baa72b88e06df18ae`, providing `MslpQuery` and `MsmPreparedData.query_mslp`.
Do not treat this wheel as a published release, and rebuild and verify it against the final merged upstream commit SHA before pushing.
Built reproducibly with `umask 0002`, `git archive`, and `SOURCE_DATE_EPOCH=315532800 python -m build --wheel --no-isolation`, matching SHA-256 `b5967d5667a6d50d7d7cfa7676e9e530761036a8a898ec960e61fceddb863926`.

The historical `jma_msm_wind-0.2.1` wheel is unchanged and is no longer installed by
production, test images, or the Local asset build.
