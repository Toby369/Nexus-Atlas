import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false}});
import { analyseNews } from "../_shared/newsScoring.ts";
const esc=(s:string)=>s.replace(/[<>]/g,"");
function analyse(title:string,summary:string,_category:string){const a=analyseNews(title,summary);return {category:a.category,market_direction:a.market_direction,impact_score:a.impact_score,btc_impact_score:a.btc_impact_score,confidence_score:a.confidence_score,mechanism:a.mechanism};}

// Die Bewertung ist deterministisch: dieselbe News ergibt bei jedem Lauf
// dieselben Werte. Zurueckgeschrieben wird deshalb nur, was sich gegenueber
// dem gespeicherten Stand aendert -- jede PATCH-Anfrage ist ein Log-Eintrag
// (Supabase Log Ingestion), vorher waren es 50 pro Lauf, 4'800 pro Tag.
function unchanged(n:any,a:ReturnType<typeof analyse>){return n.category===a.category&&n.market_direction===a.market_direction&&Number(n.impact_score)===a.impact_score&&Number(n.btc_impact_score)===a.btc_impact_score&&Number(n.confidence_score)===a.confidence_score&&n.is_market_moving===(a.impact_score>=75);}

Deno.serve(async(_req)=>{const {data:rows,error}=await db.from("news_events").select("id,title,summary,category,market_direction,impact_score,btc_impact_score,confidence_score,is_market_moving").order("published_at",{ascending:false}).limit(50);if(error)return new Response(JSON.stringify({error:String(error)}),{status:500});let updated=0,unchangedCount=0;const output=[];for(const n of rows??[]){const a=analyse(n.title,n.summary??"",n.category??"other");if(unchanged(n,a)){unchangedCount++;output.push({id:n.id,title:esc(n.title),...a});continue;}const {error:e}=await db.from("news_events").update({category:a.category,market_direction:a.market_direction,impact_score:a.impact_score,btc_impact_score:a.btc_impact_score,confidence_score:a.confidence_score,is_market_moving:a.impact_score>=75}).eq("id",n.id);if(!e){updated++;output.push({id:n.id,title:esc(n.title),...a});}}return new Response(JSON.stringify({ok:true,updated,unchanged:unchangedCount,items:output.slice(0,20)}),{headers:{"Content-Type":"application/json"}})});
