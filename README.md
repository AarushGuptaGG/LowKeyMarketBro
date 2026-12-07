# Shop Bot Dashboard (Vercel)

Controls the Discord bot from a web page: catalog and prices, ticket categories, panels,
open tickets (verify / close / message), orders, emojis and settings.

How it works: the dashboard and the bot both talk to one Upstash Redis database.
The bot polls it (every 3 s while the dashboard is open, every 30 s when idle) and applies changes.

## Deploy
1. Create a free Redis database at upstash.com (or Vercel > Storage > Upstash Redis). Copy the REST URL and REST token.
2. Put the `dashboard` folder in a GitHub repo, then Vercel > Add New > Project > import it. Framework preset: Other. No build command.
3. In Vercel > Settings > Environment Variables add:
   - ADMIN_PASSWORD  (a long password, this protects payments)
   - SESSION_SECRET  (any long random text)
   - UPSTASH_REDIS_REST_URL
   - UPSTASH_REDIS_REST_TOKEN
   Then redeploy.
4. In the bot's .env add the same UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN, run `pip install -r requirements.txt`, start the bot.
5. Open your Vercel URL and log in.
