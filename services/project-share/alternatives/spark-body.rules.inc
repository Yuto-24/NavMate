    match /projectSharePayloads/{key} {
      allow create, get, delete: if request.auth != null && request.auth.uid == '__BODY_UID__'
        && request.auth.token.firebase.sign_in_provider == 'password'
        && request.auth.token.aud == '__BODY_PROJECT__';
    }
