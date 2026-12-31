// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Keeps a failure to load part of the app (a lazy dialog whose file can't be fetched, say, when
// the connection drops before the app is cached) from taking the editor down with it. Without
// one, React unmounts the whole tree, and unsaved work is lost.

import type { ReactNode } from "react";
import { Component } from "react";

interface Props {
  /** Called once, with the error, when the children fail to load or render. */
  onError(error: unknown): void;
  children: ReactNode;
}

export class LazyBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}
