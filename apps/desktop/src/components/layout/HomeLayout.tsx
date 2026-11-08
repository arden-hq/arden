import type { ReactElement, ReactNode } from "react";
import "./home-layout.css";

export function HomeRoom({ children }: { children: ReactNode }): ReactElement {
  return <div className="home-room-layout">{children}</div>;
}

export function HomeOfferLayout({ children }: { children: ReactNode }): ReactElement {
  return <div className="home-offer-layout">{children}</div>;
}
