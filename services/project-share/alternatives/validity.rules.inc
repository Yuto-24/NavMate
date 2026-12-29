    function guardProject(b) {
      return b.account.matches('account_v1_[0-9a-f]{64}')
        ? get(/databases/$(database)/documents/googleAccounts/$(b.subject)/projects/$(b.project)).data
        : get(/databases/$(database)/documents/googleAccounts/$(b.subject)/generations/$(b.account)/projects/$(b.project)).data;
    }
    function openSource(p, id) {
      return p.schema == 1 && p.id == id && (p.deletion == 'ACTIVE'
        || (p.deletion == 'PENDING_DELETE' && p.undoUntil > request.time.toMillis()));
    }
    function guardState(b, mode) {
      let a = get(/databases/$(database)/documents/googleAccounts/$(b.subject)).data;
      let current = a.schema == 1 && a.accountId == b.account && a.state == 'ACTIVE';
      let live = current && (!b.linked || openSource(guardProject(b), b.project));
      return (mode == 'live' && live) || (mode == 'ended' && !live);
    }
    match /shareGuards/{id} {
      allow create: if id.matches('[a-f0-9]{64}')
        && request.resource.data.keys().hasOnly(['subject', 'account', 'project', 'linked'])
        && request.resource.data.linked is bool
        && active(request.resource.data.subject, request.resource.data.account)
        && guardProject(request.resource.data).deletion == 'ACTIVE'
        && openSource(guardProject(request.resource.data), request.resource.data.project);
      match /checks/{mode} {
        allow get: if request.auth == null && id.matches('[a-f0-9]{64}')
          && mode in ['live', 'ended'] && resource == null
          && guardState(get(/databases/$(database)/documents/shareGuards/$(id)).data, mode);
      }
    }
