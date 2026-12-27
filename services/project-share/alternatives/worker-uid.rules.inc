    function publisherWorker() {
      return request.auth != null && request.auth.uid == '__DEMO_UID__'
        && request.auth.token.firebase.sign_in_provider == 'password';
    }
    function shareSource(s) {
      return s.account.matches('account_v1_[0-9a-f]{64}')
        ? get(/databases/$(database)/documents/googleAccounts/$(s.owner)/projects/$(s.project)).data
        : get(/databases/$(database)/documents/googleAccounts/$(s.owner)/generations/$(s.account)/projects/$(s.project)).data;
    }
    function shareAccount(s) {
      let a = get(/databases/$(database)/documents/googleAccounts/$(s.owner)).data;
      return a.schema == 1 && a.accountId == s.account && a.state == 'ACTIVE';
    }
    function sourceAvailable(s) {
      let p = shareSource(s);
      return p.id == s.project && p.schema == 1 && (p.deletion == 'ACTIVE'
        || (p.deletion == 'PENDING_DELETE' && p.undoUntil > request.time.toMillis()));
    }
    function shareLive(s) {
      let now = request.time.toMillis();
      let start = s.lastViewed == null ? s.issuedAt : s.lastViewed;
      return now < start + 5184000000 && (s.expires == null || now < s.expires)
        && shareAccount(s) && (s.deleteWithProject == 0 || sourceAvailable(s));
    }
    function newShare(s) {
      let p = shareSource(s);
      return shareAccount(s) && p.schema == 1 && p.id == s.project && p.deletion == 'ACTIVE'
        && p.version == s.sourceVersion && s.deleteWithProject in [0, 1]
        && s.issuedAt <= request.time.toMillis() && s.lastViewed == null;
    }
    function viewed(old, next) {
      let v = next.lastViewed;
      return next.diff(old).affectedKeys().hasOnly(['lastViewed', 'nextCheck'])
        && v is int && v >= old.issuedAt && v <= request.time.toMillis()
        && (old.lastViewed == null || v >= old.lastViewed)
        && next.nextCheck == (old.expires != null && old.expires < v + 5184000000
          ? old.expires : v + 5184000000) && shareLive(old);
    }
    match /projectShares/{key} {
      allow get: if publisherWorker();
      allow list: if publisherWorker() && request.query.limit <= 17;
      allow create: if publisherWorker() && newShare(request.resource.data)
        && existsAfter(/databases/$(database)/documents/projectSharePayloads/$(key));
      allow update: if publisherWorker() && viewed(resource.data, request.resource.data);
      allow delete: if publisherWorker()
        && !existsAfter(/databases/$(database)/documents/projectSharePayloads/$(key));
    }
    match /projectSharePayloads/{key} {
      allow get: if publisherWorker()
        && shareLive(get(/databases/$(database)/documents/projectShares/$(key)).data);
      allow create: if publisherWorker() && request.resource.data.keys().hasOnly(['payload'])
        && request.resource.data.payload is string
        && existsAfter(/databases/$(database)/documents/projectShares/$(key));
      allow delete: if publisherWorker()
        && !existsAfter(/databases/$(database)/documents/projectShares/$(key));
    }
