using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "sqlite", disk = (writable = true)),
    (name = "trial", worker = (
      compatibilityDate = "2026-09-16",
      durableObjectNamespaces = [(className = "ShareQuota", uniqueKey = "nav320-local-quota", enableSql = true)],
      durableObjectStorage = (localDisk = "sqlite"),
      bindings = [
        (name = "QUOTA", durableObjectNamespace = "ShareQuota"),
        (name = "SHARE_BUDGET", json = "{\"reads\":3600,\"writes\":2000,\"deletes\":0,\"issuedBytes\":10000000}"),
        (name = "SHARE_MAINTENANCE", json = "{\"reads\":400,\"writes\":500,\"deletes\":500,\"issuedBytes\":0}")
      ],
      modules = [
        (name = "trial.mjs", esModule = embed "trial.mjs"),
        (name = "quota.mjs", esModule = embed "quota.mjs")
      ]
    ))
  ],
  sockets = [(name = "local", address = "127.0.0.1:17957", http = (), service = "trial")]
);
