import { unwrap, type PublicClients } from '@netboxplus/api';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AgeRating } from './age-ratings';
import { useGateway } from './gateway';
import { queryKeys, type Session } from './session';

const readProfiles = (auth: PublicClients['auth']) => auth.GET('/profiles');

/** A profile of the signed-in account, typed from the generated client. */
export type Profile = NonNullable<Awaited<ReturnType<typeof readProfiles>>['data']>[number];

export { ageRatings, isWithinAgeLimit, type AgeRating } from './age-ratings';

/** An account has at most this many profiles (Auth's rule); the page stops offering more. */
export const maxProfiles = 5;

export interface ProfileFields {
  readonly name: string;
  readonly maxAgeRating: AgeRating;
}

export const profileKeys = { all: ['profiles'] as const };

/** The account's profiles; only asked while there is a session. */
export function useProfiles(enabled: boolean) {
  const { clients } = useGateway();
  return useQuery({
    queryKey: profileKeys.all,
    queryFn: () => unwrap(readProfiles(clients.auth)),
    enabled,
  });
}

function useProfileChange<Variables>(send: (variables: Variables) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSettled: () => queryClient.invalidateQueries({ queryKey: profileKeys.all }),
  });
}

export function useCreateProfile() {
  const { clients } = useGateway();
  return useProfileChange((body: ProfileFields) => unwrap(clients.auth.POST('/profiles', { body })));
}

export function useUpdateProfile() {
  const { clients } = useGateway();
  return useProfileChange(({ id, ...body }: ProfileFields & { readonly id: string }) =>
    unwrap(clients.auth.PUT('/profiles/{id}', { params: { path: { id } }, body })),
  );
}

/** The backend keeps the last profile: an account always has one. */
export function useRemoveProfile() {
  const { clients } = useGateway();
  return useProfileChange((id: string) =>
    unwrap(clients.auth.DELETE('/profiles/{id}', { params: { path: { id } } })),
  );
}

export interface ProfilePinChange {
  readonly id: string;
  /** The account's password, asked again. */
  readonly password: string;
  /** Four digits; `null` takes the PIN off. */
  readonly pin: string | null;
}

/**
 * Puts a PIN on a profile, replaces it or takes it off. Every sign-in that had opened the profile has to enter the
 * new PIN, this one too.
 */
export function useSetProfilePin() {
  const { clients } = useGateway();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, password, pin }: ProfilePinChange) =>
      unwrap(clients.auth.PUT('/profiles/{id}/pin', { params: { path: { id } }, body: { password, pin } })),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: profileKeys.all });
      await queryClient.invalidateQueries({ queryKey: queryKeys.session });
    },
  });
}

/**
 * Opens a locked profile for this session with its PIN. The gateway renews the session at once; the session is asked
 * again before this resolves, so whoever chooses the profile next finds it open.
 */
export function useUnlockProfile() {
  const { clients } = useGateway();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, pin }: { readonly id: string; readonly pin: string }) =>
      unwrap(
        clients.session.POST('/session/profiles/{profileId}/unlock', {
          params: { path: { profileId: id } },
          body: { pin },
        }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.session }),
  });
}

/** Whether this session may use the profile: it has no PIN, or the session opened it. */
export function isProfileOpen(
  profile: Pick<Profile, 'id' | 'locked'>,
  session: Pick<Session, 'unlockedProfiles'> | null | undefined,
): boolean {
  return !profile.locked || (session?.unlockedProfiles.includes(profile.id) ?? false);
}
