import { readable } from "svelte/store";
import { api } from "./api";

// What the editor posts in its userAuthentication message.
type AuthEvent = { event?: string; providerId?: string; idToken?: string };

type Account = { uid: string };

function createUserAccountService() {
  // The signed-in user, as the API client knows them.
  const { subscribe } = readable<{ account: Account | null }>(
    { account: null },
    (set) => {
      const update = (userId: string | undefined) =>
        set({ account: userId ? { uid: userId } : null });
      update(api.userId());
      const stop = api.onUserChange(update);
      return () => {
        stop();
      };
    },
  );

  // Signing in is keeping the token the editor sends. A token for another
  // user than the current one is a change of user.
  function authenticateUser(authEvent: AuthEvent | undefined) {
    if (!authEvent || authEvent.event === "logout") {
      api.signOut();
      return;
    }
    if (authEvent.idToken) api.signIn(authEvent.idToken);
  }

  function logout() {
    api.signOut();
  }

  return { subscribe, logout, authenticateUser };
}

export const userAccountService = createUserAccountService();
