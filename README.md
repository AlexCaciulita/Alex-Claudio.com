# Alex Claudio Photography - Wedding Photography Website

A beautiful, responsive wedding photography website built with HTML, CSS, and JavaScript, following a comprehensive design system for documentary-style wedding photography.

## 🎯 Overview

Alex photographs each base collection himself. Six hours cost $3,500. Each additional hour costs $500. Signature is $5,200 with eight hours and the 10-inch album. Heirloom is $7,000 with ten hours, the 12-inch album and an engagement session. A second photographer is optional from eight hours for $1,000. The public guide and server use the price list in guide/index.html. Existing individual quotes retain their own pricing. Short events and small weddings use /events/. Local features live at /stories/.

The main pages use an image-led luxury wedding presentation in `editorial.css`. `studio.css` and `studio.js` add the art-direction layer (ivory palette, spaced-caps wordmark, full-bleed hero, editorial photo grid, scroll reveals, and a mobile "Check your date" prompt) to pages whose `<body>` has the `atelier` class: the homepage, Collections, and Portfolio. The homepage leads with selected photographs before the studio introduction. Use original studio photographs only; reference sites inform design, not portfolio content or press credentials. The current business name remains in place until a new studio name is selected.

## ✨ Features

### Design System Implementation
- **Typography**: Cormorant Garamond for headings, Inter for body text
- **Color Palette**: Warm, documentary-inspired colors with accent gold (#D1A574)
- **Layout**: Responsive grid system with proper spacing and breakpoints
- **Animations**: Smooth transitions and hover effects

### Key Components
- **Hero Carousel**: Full-screen image carousel with autoplay and controls
- **Portfolio Grid**: Responsive masonry-style gallery with hover effects
- **Testimonials**: Elegant testimonial display with accent styling
- **Contact Form**: Functional contact form with validation
- **Mobile Navigation**: Hamburger menu with smooth animations

### Technical Features
- **Responsive Design**: Mobile-first approach with breakpoints at 768px, 1024px, 1280px
- **Accessibility**: WCAG AA compliant with proper focus states and ARIA labels
- **Performance**: Optimized images, lazy loading, and smooth scrolling
- **SEO Ready**: Proper meta tags, Open Graph, and semantic HTML

## 🚀 Getting Started

### Prerequisites
- A modern web browser
- Basic understanding of HTML, CSS, and JavaScript

### Installation
1. Download or clone the project files
2. Open `index.html` in your web browser
3. The website should load with all functionality intact

### File Structure
```
alex-claudio-photography/
├── index.html          # Main HTML file
├── styles.css          # CSS styles and design tokens
├── script.js           # JavaScript functionality
├── design.json         # Design system specification
└── README.md           # This file
```

## 🎨 Design System

### Colors
- **Canvas**: #0F0F12 (Dark background)
- **Paper**: #F7F5F2 (Light background)
- **Ink**: #161617 (Primary text)
- **Accent**: #D1A574 (Gold accent)
- **Muted Ink**: #4A4A4F (Secondary text)

### Typography
- **Headings**: Cormorant Garamond (Light 300, Regular 400)
- **Body**: Inter (Regular 400, Medium 500)
- **Display**: clamp(42px, 5vw, 64px)
- **H1**: clamp(32px, 4vw, 40px)
- **H2**: clamp(26px, 3vw, 32px)

### Spacing
- **Container Gutters**: 16px (mobile) → 24px (tablet) → 40px (desktop) → 72px (wide)
- **Section Padding**: 64px (mobile) → 96px (desktop)
- **Grid Gaps**: 16px (mobile) → 24px (tablet) → 32px (desktop)

## 📱 Responsive Breakpoints

- **Mobile**: < 768px
- **Tablet**: 768px - 1023px
- **Desktop**: 1024px - 1279px
- **Wide**: 1280px+

## 🔧 Customization

### Updating Content
1. **Hero Images**: Replace the Unsplash URLs in `index.html` with your own images
2. **Portfolio**: Update the portfolio grid with your actual wedding photos
3. **Contact Info**: Modify the contact details in the contact section
4. **About Section**: Update the photographer bio and portrait

### Styling Changes
1. **Colors**: Modify CSS custom properties in `:root` section of `styles.css`
2. **Typography**: Update font imports and CSS variables
3. **Layout**: Adjust grid columns and spacing in the CSS

### A couple's proposal page
Each couple can have a private page at `/for/<names>-investment/` (for example
`for/andrew-and-mylaina-investment/index.html`). A page that moves gets an entry in `movedProposals` in `server.js`. It shares `for/proposal.css` and `for/proposal.js`; the prices it quotes,
the wedding date and the couple's budget live in the page's `<script type="application/json" id="proposal">` block.
These pages are never indexed (a `noindex` meta tag and an `X-Robots-Tag` header), never go in `sitemap.xml` or the
menus, and never carry the couple's own email addresses. `tests/proposal.test.mjs` checks all of this.

### Adding Features
1. **Blog Section**: Add a new section following the existing pattern
2. **Pricing**: Create a pricing table component
3. **Gallery**: Implement a lightbox for portfolio images

## 🎯 Key Sections

### 1. Navigation
- Fixed header with scroll effect
- Mobile hamburger menu
- Smooth scrolling to sections

### 2. Hero Carousel
- 3 rotating images with overlay text
- Autoplay with 4.5-second intervals
- Manual controls (dots and arrows)
- Pauses on hover

### 3. Portfolio Grid
- 3-column desktop, 2-column tablet, 1-column mobile
- Hover effects with scale and overlay movement
- Image overlays with couple names and locations

### 4. Testimonials
- Centered quote with accent line
- Italic typography for elegance
- Author attribution

### 5. About Section
- Two-column layout (desktop)
- Photographer portrait
- Professional bio

### 6. Contact Form
- Name, email, event date, message fields
- Client-side validation
- Success/error handling

## 🔍 SEO & Performance

### Meta Tags
- Title: "Alex Claudio Photography | Documentary Wedding Photography"
- Description: Optimized for wedding photography keywords
- Open Graph: Social media sharing optimization

### Performance Optimizations
- Lazy loading for images
- Debounced scroll events
- Optimized CSS with custom properties
- Minimal JavaScript footprint

### Accessibility
- WCAG AA contrast ratios
- Keyboard navigation support
- Screen reader friendly
- Focus management

## 🛠️ Browser Support

- Chrome 90+
- Firefox 88+
- Safari 14+
- Edge 90+

## 📞 Contact & Support

For questions about this website template or customization requests:

- **Email**: hello@alexclaudio.com
- **Phone**: (555) 123-4567
- **Location**: San Francisco, CA

## 📄 License

This website template is created for Alex Claudio Photography. Please respect the design and branding when using or modifying.

## 🚀 Deployment

The production site runs as a Node.js web service on Railway. `server.js` serves
the static site and provides the inquiry and private-gallery APIs. Railway uses
`.railway/railway.ts` for its source, variables, start command, health check,
and region.

### Deploy with Railway

1. Install the Railway CLI and run `railway login`.
2. Link this folder with `railway link`, or create a project with
   `railway init --name alex-claudio-com`.
3. Add the environment variables listed below.
4. Run `railway up --detach`.
5. Add `alex-claudio.com` and `www.alex-claudio.com` with `railway domain`, then
   copy the returned DNS records into the domain's DNS provider.

Railway injects `PORT`; do not set it manually. The service listens on all
interfaces and exposes `GET /health` for deployment health checks.

## 🔄 Updates & Maintenance

### Regular Updates
- Update portfolio images quarterly
- Refresh testimonials annually
- Check and update contact information
- Monitor form submissions

### Technical Maintenance
- Keep dependencies updated
- Monitor performance metrics
- Test across different devices
- Validate accessibility compliance

---

**Built with ❤️ for Alex Claudio Photography**

## Editing the main pages

The homepage (`/`), portfolio (`/portfolio/`), Journal (`/blog/` and its articles)
and privacy notice (`/privacy/`) are generated. Edit the sources in `design/`, not the
HTML files they produce:

- `design/the-day.*` — homepage structure, styles and motion (shared by every page)
- `design/work.*` and `design/portfolio-source.html` — the portfolio and its 46 photographs
- `design/journal.*`, `design/journal-src/` and `design/build-journal.js` — the Journal articles and privacy notice
- `design/fonts.json` — the two single-line handwriting fonts (see `design/FONTS-OFL.txt`)

Then rebuild and test:

```
node design/build-production.js
npm test
```

The build writes the eight pages above, `favicon.svg` and the font licence, and stops if
any preview wording, `noindex` tag, third-party request or broken link would reach a page.
Fonts (Fraunces, DM Mono) and photographs are served from this site; no page loads
analytics, advertising pixels or third-party scripts. `/pricing/` redirects to
`/#collections`, and client galleries open at `/gallery/<code>`.

## Runtime environment variables

Inquiry submissions are accepted at `POST /api/submissions`. They are emailed
through Resend and can also be appended to a Google Sheet:

- `RESEND_API_KEY` — Resend API key
- `CONTACT_TO_EMAIL` — optional recipient; defaults to `contact@alex-claudio.com`
- `CONTACT_FROM_EMAIL` — optional verified sender; defaults to Resend's onboarding sender
- `GOOGLE_SHEET_ID` — optional target Google Sheet ID
- `GOOGLE_SERVICE_ACCOUNT_EMAIL` — service account email
- `GOOGLE_SERVICE_ACCOUNT_KEY` — service account private key (escaped `\\n` newlines are supported)
- `GOOGLE_SHEET_RANGE` — optional; defaults to `Leads!A:F`

Private galleries use Cloudflare R2 and require:

- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET_NAME`
- `R2_PUBLIC_DOMAIN` — hostname or HTTPS origin for the public R2 bucket

At least one inquiry destination (Resend, Google Sheets or the studio dashboard's file) must
be configured. The server rejects a submission instead of displaying a false success if no
destination accepts it.

## Studio dashboard

`/admin` is the private studio dashboard: every inquiry with its status (new, replied,
booked, not booked), private notes, agreed and received amounts, a wedding calendar, and
a read-only view of what the earlier dashboard saved. It keeps everything in one SQLite
file on the service's Railway volume, using the SQLite built into Node 22, so there is no
separate database service. It needs:

- `ADMIN_PASSWORD` — the sign-in password, at least 12 characters. Without it the
  sign-in page says the dashboard isn't set up and nobody can sign in.
- A Railway volume on the service (`RAILWAY_VOLUME_MOUNT_PATH`, mounted at `/data`). The
  dashboard's file is `/data/studio.sqlite`; `STUDIO_DB_PATH` can point elsewhere.
- `DATABASE_PATH` (optional) — the earlier dashboard's `admin.sqlite`. It is never opened
  where it lies: it is copied to a temporary folder and only the copy is read. Its weddings
  and notes are copied into Inquiries once (a restart copies nothing twice, and a deleted
  wedding stays deleted); everything else in it shows under Old records.

Each letter from the website is also saved in the file. A complete copy is made every day
into `/data/backups/studio/` and the newest 30 are kept; Setup has a button to download a
copy to keep somewhere other than Railway. Columns that look like passwords, hashes or keys
are never shown. Sign-ins are held in memory, so a deploy or restart signs everyone out.
After five wrong passwords from one address, sign-in pauses for 15 minutes, and after 50
from anywhere it pauses for browsers that haven't signed in before; browsers that have are
remembered for 180 days by a cookie signed with a key kept in the dashboard's file, so
strangers can't lock the owner out. Changing `ADMIN_PASSWORD` forgets every remembered
browser.

Analytics shows visits to the website, counted by the site itself in the same file. Every
public page and client gallery loads `assets/visits.js`, which sends the page, the referring
site, UTM tags, the device type and the time zone to `POST /api/visit`, then how long the
page stayed in front. The server keeps only summaries: the referring host, the browser and
system, and the country the time zone belongs to (`server/timezones.js`). It sets no
cookies and stores no IP addresses. Visits are grouped by a keyed hash of the address and
browser whose key changes daily, so nobody can be followed from one day to the next.
Inquiries and `/cdn` gallery downloads are counted with the visit they happened in. Visits
older than 13 months are deleted. Opening the dashboard marks that browser so its own visits
aren't counted; the note at the bottom of Analytics switches this off and on. If counting
changes, update the "Counting visits" section of the privacy page (`design/build-journal.js`).

`.railway/railway.ts` does not describe the volume: don't run `railway config apply` with
it, or Railway would remove what the file doesn't list.

## Lead capture to Excel/Sheets

To log each submission to a spreadsheet (easy to export to Excel), configure:

- `GOOGLE_SHEET_ID` — the target Google Sheet ID (create a sheet with a tab named `Leads` or set `GOOGLE_SHEET_RANGE`)
- `GOOGLE_SERVICE_ACCOUNT_EMAIL` — service account email
- `GOOGLE_SERVICE_ACCOUNT_KEY` — service account private key (paste with `\n` for newlines)
- `GOOGLE_SHEET_RANGE` (optional) — e.g. `Leads!A:F`

Columns saved: timestamp, form name, name, email, phone, source/referral. Railway
installs the `googleapis` dependency during build via `package.json`.

Quick setup steps:
1) Create a Google Cloud service account with Sheets access; share the target sheet with that service account email.
2) Add the credentials as environment variables in the Railway service.
3) Deploy; new submissions will append rows automatically.
4) Download as Excel (`File → Download → Microsoft Excel (.xlsx)`) anytime.
