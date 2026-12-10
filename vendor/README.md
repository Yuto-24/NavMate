# Weather dependency

The candidate uses `jma_gpv_weather-0.8.0-py3-none-any.whl` from
[Yuto-24/jma-gpv-weather](https://github.com/Yuto-24/jma-gpv-weather/commit/dcfc7aad865d34ac0414bb694ef4c0657606fee6).
It adds opt-in native pressure-level temperature to the humidity profile API.
Built from a clean git archive with `SOURCE_DATE_EPOCH=315532800 python -m build --wheel --no-isolation`.
SHA-256: `f4140bca16272c825ff7e995b7f747d757c472b8e03211cc361faa4d7f341a70`.

The historical `jma_msm_wind-0.2.1` wheel is unchanged and is no longer installed by
production, test images, or the Local asset build.
