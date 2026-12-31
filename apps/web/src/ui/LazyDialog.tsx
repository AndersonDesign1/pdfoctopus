// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A dialog that isn't opened often, so its code loads when it's first needed. React's own `lazy`
// remembers a failed load for good; here the next time it's opened tries again.

import type { ComponentType, LazyExoticComponent } from "react";
import { lazy, Suspense } from "react";
import { LazyBoundary } from "./LazyBoundary";

export interface DialogCode<P> {
  Dialog: LazyExoticComponent<ComponentType<P>>;
  /** Forget a failed load. */
  reset(): void;
}

export function dialogCode<P>(load: () => Promise<ComponentType<P>>): DialogCode<P> {
  const attempt = () => lazy(async () => ({ default: await load() }));
  const code = {
    Dialog: attempt(),
    reset() {
      code.Dialog = attempt();
    },
  };
  return code;
}

export function LazyDialog<P extends object>({
  code,
  props,
  onFailed,
}: {
  code: DialogCode<P>;
  props: P;
  onFailed(err: unknown): void;
}) {
  // Any component of props P; `lazy` only keeps its exact type.
  const Dialog = code.Dialog as unknown as ComponentType<P>;
  return (
    <LazyBoundary
      onError={(err) => {
        code.reset();
        onFailed(err);
      }}
    >
      <Suspense fallback={null}>
        <Dialog {...props} />
      </Suspense>
    </LazyBoundary>
  );
}
