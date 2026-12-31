// SPDX-License-Identifier: AGPL-3.0-or-later
//
// State that lives outside React: a class owns it and changes it, and components follow it with
// `useObserved`. For what must outlast the component showing it (a document in a tab that isn't
// in front) or be used by code that isn't a component.

import { useSyncExternalStore } from "react";

export abstract class Observable<S extends object> {
  private readonly listeners = new Set<() => void>();

  protected constructor(private current: S) {}

  /** The state now. Never changed in place: a new object after each change. */
  get state(): S {
    return this.current;
  }

  // Arrow functions, so they can be handed to React as they are.
  readonly getState = (): S => this.current;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Change some of the state. Nobody is told when that changes nothing. */
  protected set(change: Partial<S>): void {
    const keys = Object.keys(change) as (keyof S)[];
    if (keys.every((key) => Object.is(this.current[key], change[key]))) {
      return;
    }
    this.current = { ...this.current, ...change };
    for (const listener of this.listeners) {
      listener();
    }
  }
}

/** The state of something observable, kept up to date in a component. */
export function useObserved<S extends object>(source: Observable<S>): S {
  return useSyncExternalStore(source.subscribe, source.getState);
}
