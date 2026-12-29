import { useEffect, useState } from "react";
import { BadgeCheck, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

type Review = { id: string; rating: number; created_at: string; status: string; body: string };

export function ProductReviews({ code, role }: { code: string; role?: string }) {
  const [data, setData] = useState<{ reviews: Review[]; admin: boolean }>();
  const [message, setMessage] = useState("");
  const [rating, setRating] = useState(0);
  const [body, setBody] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(3);
  let receipt: string | null = null;
  try { receipt = localStorage.getItem("internext-review:" + code); } catch { /* Optional receipt */ }

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/reviews?code=" + encodeURIComponent(code), { signal: controller.signal })
      .then(async res => {
        if (!res.ok) return;
        const result = await res.json();
        if (!controller.signal.aborted && Array.isArray(result.reviews)) setData(result);
      }).catch(() => undefined);
    return () => controller.abort();
  }, [code, revision, role]);

  if (!data || (!data.reviews.length && !receipt && !message)) return null;
  const published = data.reviews.filter(review => review.status === "published");
  const average = published.reduce((sum, r) => sum + r.rating, 0) / published.length;
  const save = async (id?: string, status?: string) => {
    setBusy(true);
    try {
      const response = await fetch("/api/reviews", {
        method: id ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { code, id, status } : { code, receipt, rating, body }),
      });
      const result = await response.json();
      if (!id && (response.ok || response.status === 409)) localStorage.removeItem("internext-review:" + code);
      if (response.ok) setRevision(r => r + 1);
      setMessage(result.message);
    } catch {
      setMessage("Could not save your review. Please try again.");
    } finally { setBusy(false); }
  };

  return <section id="reviews" className="mt-8 border-t py-6">
    <h2 className="text-xl font-semibold">Customer reviews</h2>
    {published.length > 0 && <p className="mt-2 text-sm">{average.toFixed(1)} out of 5 · {published.length} verified {published.length === 1 ? "review" : "reviews"}</p>}
    {data.reviews.slice(0, limit).map(r => <article key={r.id} className="mt-4 border-t py-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Star className="h-4 w-4 fill-amber-400 text-amber-500" /> {r.rating}/5
        <BadgeCheck className="ml-2 h-4 w-4 text-emerald-700" /> Verified purchase
        <time className="text-muted-foreground">{new Date(r.created_at).toLocaleDateString("en-AU")}</time>
      </div>
      <p className="mt-2 whitespace-pre-wrap break-words">{r.body}</p>
      {data.admin && <div className="mt-3 flex flex-wrap items-center gap-2">
        {r.status === "pending" && <Button disabled={busy} onClick={() => save(r.id, "published")}>Publish review</Button>}
        <Button variant="outline" disabled={busy} onClick={() => save(r.id, "hidden")}>Hide review</Button>
      </div>}
    </article>)}
    {data.reviews.length > limit && <Button variant="outline" onClick={() => setLimit(limit + 5)}>More reviews</Button>}
    {receipt && <form className="mt-4 max-w-xl space-y-3" onSubmit={e => { e.preventDefault(); void save(); }}>
      <fieldset><legend className="font-medium">Rate your purchase</legend>
        <div className="flex">{[1,2,3,4,5].map(n => <button type="button" className="p-2" key={n} aria-label={n + " out of 5"} aria-pressed={rating === n} onClick={() => setRating(n)}>
          <Star className={rating >= n ? "fill-amber-400 text-amber-500" : "text-muted-foreground"} />
        </button>)}</div>
      </fieldset>
      <Textarea value={body} required minLength={10} maxLength={1500} aria-label="Your review" placeholder="What worked well? What could be better?" onChange={e => setBody(e.target.value)} />
      <Button type="submit" disabled={busy || !rating || body.trim().length < 10}>Submit review</Button>
    </form>}
    <p className="mt-2 text-sm" role="status">{message}</p>
  </section>;
}
