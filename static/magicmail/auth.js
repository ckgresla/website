import { api, scope } from './gmail.js';
import { googleClientId } from './config.js';
let loading;
export const clientId = () =>
  googleClientId || localStorage.getItem('magicmail.client') || '';
export function prepareLogin() {
  if (!loading)
    loading = new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = 'https://accounts.google.com/gsi/client';
      tag.async = true;
      tag.onload = resolve;
      tag.onerror = () => {
        loading = null;
        tag.remove();
        reject(
          new Error(
            'Could not load Google sign-in. Check the network and try again.',
          ),
        );
      };
      document.head.append(tag);
    });
  return loading;
}
export function authorize(hint) {
  return new Promise((resolve, reject) => {
    const oauth = globalThis.google.accounts.oauth2;
    const client = oauth.initTokenClient({
      client_id: clientId(),
      scope,
      include_granted_scopes: false,
      hint: hint || undefined,
      error_callback: (e) =>
        reject(
          new Error(
            e.type === 'popup_closed'
              ? 'Google sign-in was closed.'
              : 'Allow the Google sign-in popup and try again.',
          ),
        ),
      callback: async (response) => {
        try {
          if (response.error || !oauth.hasGrantedAllScopes(response, scope))
            throw new Error('Gmail access was not granted.');
          const auth = {
            id: crypto.randomUUID(),
            token: response.access_token,
            expires: Date.now() + Number(response.expires_in) * 1000,
          };
          auth.email = (await api(auth, 'profile')).emailAddress;
          resolve(auth);
        } catch (error) {
          reject(error);
        }
      },
    });
    client.requestAccessToken({ prompt: hint ? '' : 'select_account' });
  });
}
