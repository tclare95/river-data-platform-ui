"use client";

import { Component, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Button } from "@/components/button";
import { ErrorState } from "@/components/states";

class Boundary extends Component<{ fallback: ReactNode; children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * A part of the page whose code loads apart from it. If that fails, only this part shows an error, with a retry.
 * `create` runs again for each retry, because React keeps a failed import.
 */
export function lazyPart<Props extends object>(
  create: () => ComponentType<Props>,
  title: string,
  errorClass?: string,
) {
  let latest = create();
  return function LazyPart(props: Props) {
    const [{ Part, attempt }, setPart] = useState(() => ({ Part: latest, attempt: 0 }));
    const container = useRef<HTMLDivElement>(null);
    function retry() {
      latest = create();
      setPart({ Part: latest, attempt: attempt + 1 });
      // The button is about to go.
      container.current?.focus({ preventScroll: true });
    }
    return (
      <div ref={container} tabIndex={-1} className="outline-none">
        <Boundary
          key={attempt}
          fallback={
            <ErrorState
              title={title}
              className={errorClass}
              action={<Button onClick={retry}>Retry</Button>}
            />
          }
        >
          <Part {...props} />
        </Boundary>
      </div>
    );
  };
}
