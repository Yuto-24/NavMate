    match /projectShares/{key} {
      allow create: if publisherWorker() && request.resource.data.ended == false
        && newShare(request.resource.data);
      allow get: if publisherWorker() && !resource.data.ended && shareLive(resource.data);
      allow list: if publisherWorker() && request.query.limit <= 17;
      allow update: if publisherWorker() && !resource.data.ended
        && viewed(resource.data, request.resource.data);
      allow update: if request.resource.data.diff(resource.data).affectedKeys().hasOnly(['ended', 'nextCheck'])
        && request.resource.data.ended == true && request.resource.data.nextCheck == 0
        && ((publisherWorker() && (resource.data.ended || !shareLive(resource.data)))
          || (owner(resource.data.owner) && active(resource.data.owner, resource.data.account)));
      allow delete: if publisherWorker() && resource.data.ended;
    }
