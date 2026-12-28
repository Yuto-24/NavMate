# Weather dependency

`jma_gpv_weather-0.9.0-py3-none-any.whl` is built from merged [PR #30](https://github.com/Yuto-24/jma-gpv-weather/pull/30) at source commit `56d82de99bd8e3e4806dc78af208ecc36438548e`, providing `MslpQuery` and `MsmPreparedData.query_mslp`.
Rebuilt from the merged upstream tree on 2026-12-28; byte-identical to the validated candidate. The wheel is vendored directly, not published to an external registry.
Built reproducibly with `umask 0002`, `git archive`, and `SOURCE_DATE_EPOCH=315532800 python -m build --wheel --no-isolation`, matching SHA-256 `b5967d5667a6d50d7d7cfa7676e9e530761036a8a898ec960e61fceddb863926`.

The historical `jma_msm_wind-0.2.1` wheel is unchanged and is no longer installed by
production, test images, or the Local asset build.
