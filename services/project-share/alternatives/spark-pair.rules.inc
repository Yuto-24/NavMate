    match /projectShares/{key} {
      allow create: if publisherWorker() && request.resource.data.ended == false
        && newShare(request.resource.data);
      allow delete: if publisherWorker() && resource.data.ended;
    }
