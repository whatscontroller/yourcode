import React from "react";
import ReactDOM from "react-dom/client";
import { StoreProvider } from "./lib/store";
import { App } from "./App";
import "./styles.css";

document.body.classList.toggle("is-electron", Boolean(window.yourcode));

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <StoreProvider>
      <App />
    </StoreProvider>
  </React.StrictMode>,
);
