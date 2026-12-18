'use client';

import { useLogin } from "@/hooks/useLogin";
import { useRouter } from "next/navigation";

// This route is a stale duplicate of /events/new and must not expose the
// event creation form. The page only redirects (no form, no state hooks):
// authenticated users go to the real page, anonymous users go to /login —
// the same guard as src/app/events/new/page.jsx.
export default function NewEvent() {
    const { user, isLoading: isSessionLoading } = useLogin();
    const router = useRouter();

    if (!isSessionLoading && !user) {
        router.replace("/login?redirect=%2Fusers%2Fnew");
    }
    if (!isSessionLoading && user) {
        router.replace("/events/new");
    }

    return null;
}
