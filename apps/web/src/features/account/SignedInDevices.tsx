import Link from "next/link";
import type { ReactNode } from "react";

import { Card } from "@/components/ui/Card";
import { Bone, Loading } from "@/components/ui/Skeleton";
import { DeviceList, DevicesError } from "@/features/account/DeviceList";
import { deviceRows } from "@/features/account/devices";
import { ApiError, callBackend } from "@/lib/backend";
import { redirectToSignIn } from "@/lib/session";
import type { Device } from "@/lib/types";

const HEADING = "devices-heading";

/** The section's heading and help, the same in every state. */
function Frame({ children }: { children: ReactNode }): ReactNode {
  return (
    <section aria-labelledby={HEADING} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id={HEADING} tabIndex={-1} className="font-display text-headline text-ink">
          Signed-in devices
        </h2>
        <p className="text-small text-muted">
          Lost your phone? Sign it out here, then{" "}
          <Link
            href="/account/password"
            className="font-bold text-accent underline-offset-4 hover:underline"
          >
            change your password
          </Link>
          . A new password signs out every other device too.
        </p>
      </div>
      {children}
    </section>
  );
}

/** Shown while the list loads (the account page streams it in). */
export function SignedInDevicesLoading(): ReactNode {
  return (
    <Frame>
      <Loading>
        {/* On the L1 card the list itself sits on. */}
        <Card className="flex flex-col divide-y divide-line">
          {[0, 1].map((i) => (
            <div key={i} className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0">
              <Bone className="h-6 w-1/2 rounded-control" />
              <Bone className="h-4 w-2/3 rounded-control" />
              <Bone className="h-4 w-1/2 rounded-control" />
            </div>
          ))}
        </Card>
      </Loading>
    </Frame>
  );
}

/**
 * Where this account is signed in, for a lost phone. A failed load stays inside this section
 * (the rest of the account page still works) and offers a retry; a lost session signs in again.
 */
export async function SignedInDevices({ token }: { token: string }): Promise<ReactNode> {
  let devices: Device[];
  try {
    devices = await callBackend<Device[]>("/auth/devices", { token });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return redirectToSignIn();
    return (
      <Frame>
        <DevicesError />
      </Frame>
    );
  }
  return (
    <Frame>
      <DeviceList rows={deviceRows(devices)} headingId={HEADING} />
    </Frame>
  );
}
