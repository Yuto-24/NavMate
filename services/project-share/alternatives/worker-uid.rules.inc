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
