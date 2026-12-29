    function balanced(key, delta) {
      let path = /databases/$(database)/documents/shareStorage/current;
      let next = getAfter(path).data;
      return next.key == key && next.used == get(path).data.used + delta;
    }
    match /shareStorage/current {
      allow get: if publisherWorker();
      allow create: if publisherWorker() && request.resource.data.used == 0;
      allow update: if publisherWorker() && request.resource.data.used is int
        && request.resource.data.used >= 0 && request.resource.data.used <= __CAP__
        && pairChanged(request.resource.data.key);
      function pairChanged(key) {
        let path = /databases/$(database)/documents/projectShares/$(key);
        return exists(path) != existsAfter(path);
      }
    }
    match /projectShares/{key} {
      allow create: if publisherWorker() && newShare(request.resource.data)
        && request.resource.data.ended == false
        && request.resource.data.bytes == __OVERHEAD__ +
          getAfter(/databases/$(database)/documents/projectSharePayloads/$(key)).data.payload.size()
        && balanced(key, request.resource.data.bytes);
      allow delete: if publisherWorker() && resource.data.ended
        && !existsAfter(/databases/$(database)/documents/projectSharePayloads/$(key))
        && balanced(key, 0 - resource.data.bytes);
    }
    match /projectSharePayloads/{key} {
      allow get: if request.auth != null && request.auth.uid == '__BODY_UID__'
        && request.auth.token.firebase.sign_in_provider == 'password'
        && request.auth.token.aud == '__BODY_PROJECT__';
      allow create: if publisherWorker() && request.resource.data.payload is bytes
        && !exists(/databases/$(database)/documents/projectShares/$(key))
        && existsAfter(/databases/$(database)/documents/projectShares/$(key));
      allow delete: if publisherWorker()
        && !existsAfter(/databases/$(database)/documents/projectShares/$(key));
    }
