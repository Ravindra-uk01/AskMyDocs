import type { Metadata } from "next";
import { AppHeader } from "@/components/app-header";
import { ToastProvider } from "@/components/ui/toast";
import { AuthProvider } from "@/lib/auth-context";

export const metadata: Metadata = { title: "Dashboard · AskMyDocs" };

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <ToastProvider>
        <div className="flex flex-1 flex-col bg-zinc-50 dark:bg-black">
          <AppHeader />
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">{children}</main>
        </div>
      </ToastProvider>
    </AuthProvider>
  );
}
