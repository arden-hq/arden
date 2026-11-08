import { useEffect } from "react";
import { Footer, Header } from "./chrome";
import { CONTACT } from "./site";

const OPERATOR = "Timur Ganiev, doing business as Intention";

function LegalPage({ title, effective, children }: { title: string; effective: string; children: React.ReactNode }) {
  useEffect(() => {
    document.title = `${title} — Arden`;
  }, [title]);
  return (
    <>
      <Header />
      <main className="wrap legal">
        <h1>{title}</h1>
        <p className="legal-updated">Effective {effective}</p>
        {children}
      </main>
      <Footer />
    </>
  );
}

const Mail = () => <a href={`mailto:${CONTACT}`}>{CONTACT}</a>;

export function Terms() {
  return (
    <LegalPage title="Terms of Service" effective="September 24, 2026">
      <p>
        These Terms of Service (“Terms”) govern your use of the Arden desktop application (“Arden”) and this website,
        provided by {OPERATOR} (“Intention”, “we”, “us”). By downloading, installing or using Arden, you agree to these
        Terms. If you do not agree, do not use Arden.
      </p>

      <h2>1. Eligibility</h2>
      <p>You must be at least 18 years old, or the age of majority where you live, to use Arden.</p>

      <h2>2. The service</h2>
      <p>
        Arden is a personal assistant that runs on your Mac. It is currently free. It uses the ChatGPT plan you already
        have for its AI models and, if you choose, services you connect such as Google. Arden is in active development;
        features may change or be removed.
      </p>

      <h2>3. License</h2>
      <ul>
        <li>We grant you a personal, non-exclusive, non-transferable, revocable license to install and use Arden on computers you own or control.</li>
        <li>Arden and its code remain our property. All rights not expressly granted are reserved.</li>
        <li>Arden includes open-source components, which are licensed to you under their own licenses.</li>
      </ul>

      <h2>4. Acceptable use</h2>
      <p>You may not:</p>
      <ul>
        <li>sell, rent, sublicense or redistribute Arden;</li>
        <li>reverse-engineer, decompile or disassemble Arden, except where the law allows it despite this restriction;</li>
        <li>use Arden to break the law, or the terms or usage policies of OpenAI or any service you connect;</li>
        <li>send spam or bulk messages through connected accounts;</li>
        <li>access accounts or data you are not authorized to access;</li>
        <li>use Arden to surveil, harass or harm anyone, or to create or spread malware;</li>
        <li>try to bypass Arden’s safety controls, including its approval modes and blocklist.</li>
      </ul>

      <h2>5. Your ChatGPT plan and other services</h2>
      <ul>
        <li>Arden is not affiliated with, endorsed or sponsored by OpenAI or Google. ChatGPT is a trademark of OpenAI.</li>
        <li>Your use of ChatGPT is governed by OpenAI’s terms and usage policies. Arden’s requests count against your plan’s limits, and OpenAI may change or end this kind of access at any time.</li>
        <li>Services you connect are governed by their own terms. We do not control them and cannot guarantee they will keep working with Arden.</li>
        <li>If you connect Google, you do it through your own Google Cloud project. You are responsible for that project and for following Google’s terms for it.</li>
      </ul>

      <h2>6. Actions Arden takes for you</h2>
      <ul>
        <li>Arden can take real actions, such as sending email, changing files, running commands and browsing the web.</li>
        <li>How often Arden asks before acting depends on the approval mode you choose. You are responsible for the actions you allow.</li>
      </ul>

      <h2>7. AI output</h2>
      <p>
        What Arden produces (“Output”) is provided as is and is subject to Section 10. Output may be inaccurate,
        incomplete or not unique, and may resemble other people’s work. We do not guarantee that Output is free of errors
        or intellectual property claims, and it is not legal, medical, financial or other professional advice.
      </p>
      <p>
        You are responsible for reviewing Output before you rely on it or act on it, and for your use of it, including
        making sure it complies with the law and does not infringe anyone’s rights.
      </p>

      <h2>8. Updates</h2>
      <p>Arden checks for updates, downloads them automatically and installs them when you restart it. Some features may require the latest version.</p>

      <h2>9. Your content and feedback</h2>
      <ul>
        <li>Your chats, memory and files remain yours and stay on your Mac. We do not receive them unless you include them in a bug report.</li>
        <li>If you send us feedback or suggestions, we may use them freely and without obligation to you.</li>
      </ul>

      <h2>10. Disclaimer of warranties</h2>
      <p>
        We provide Arden and this website “as is” and “as available”, without warranty of any kind. We disclaim all
        warranties, whether express, implied or statutory, including merchantability, fitness for a particular purpose,
        title, security, accuracy and non-infringement.
      </p>
      <p>
        We do not warrant that Arden will meet your requirements; that it will be uninterrupted, timely, secure or
        error-free; that any defects will be corrected; or that it is free of harmful components. You are responsible
        for backing up anything that matters. Some jurisdictions do not allow these exclusions, so some may not apply to
        you.
      </p>

      <h2>11. Limitation of liability</h2>
      <p>
        To the fullest extent the law allows, we are not liable to you or anyone else for any loss of profits, use,
        goodwill or data, or for any incidental, indirect, special, consequential or exemplary damages, however arising,
        that result from:
      </p>
      <ul>
        <li>your use of, or inability to use, Arden;</li>
        <li>actions Arden takes that you allowed, or its Output;</li>
        <li>any change, suspension or discontinuation of Arden;</li>
        <li>services you connect, including OpenAI and Google, or any change to your access to them;</li>
        <li>unauthorized access to your Mac, accounts or data; or</li>
        <li>any other matter relating to Arden.</li>
      </ul>
      <p>
        This applies even if we were told such damages were possible. We are not liable for failures or delays caused by
        things beyond our reasonable control. Our total liability for any claim is limited to US$50. Nothing in these
        Terms limits liability that cannot be limited by law, including for death or personal injury caused by
        negligence, or for fraud.
      </p>

      <h2>12. Indemnity</h2>
      <p>
        To the extent the law allows, you agree to indemnify and hold us harmless from claims, liabilities and expenses,
        including reasonable legal fees, arising from your use of Arden, your breach of these Terms, or actions you
        allowed Arden to take — provided that we promptly notify you of the claim, let you control its defense and
        settlement (you may not settle it without fully releasing us), and give you reasonable help at your expense.
      </p>

      <h2>13. Termination</h2>
      <p>
        You may stop using Arden at any time by deleting it. We may discontinue Arden or end your license if you breach
        these Terms. Sections 7, 9–12 and 14, and any of our rights under these Terms, survive termination.
      </p>

      <h2>14. Changes and general terms</h2>
      <p>
        We may change these Terms. We will announce material changes at least 30 days before they take effect, on this
        page and, where we can, in Arden; using Arden after that means you accept them. For other changes, such as fixing
        a typo, the updated Terms apply when posted. The effective date above shows the current version. We may change
        or discontinue Arden, in whole or in part, at any time.
      </p>
      <ul>
        <li>We may assign these Terms, in whole or in part, including to a company we form to run Arden. You may not assign them without our prior written consent.</li>
        <li>If any part of these Terms is held invalid, it will be read to reflect our original intent, and the rest remains in full force. Not enforcing a provision is not a waiver of it.</li>
        <li>These Terms and the Privacy Policy are the entire agreement between you and us about Arden.</li>
        <li>You must comply with export and sanctions laws that apply to you.</li>
        <li>If you use Arden as a consumer, nothing in these Terms takes away the protection of the mandatory laws of the country where you live.</li>
      </ul>

      <h2>15. Contact</h2>
      <p>
        Questions about these Terms: <Mail />.
      </p>
    </LegalPage>
  );
}

export function Privacy() {
  return (
    <LegalPage title="Privacy Policy" effective="September 25, 2026">
      <p>
        This Privacy Policy explains what information the Arden desktop application (“Arden”) and this website handle,
        and why. Arden is provided by {OPERATOR} (“Intention”, “we”, “us”). Arden is built to keep your data on your
        Mac: this policy lists everything that leaves it.
      </p>

      <h2>1. Summary</h2>
      <div className="legal-table">
        <table>
          <thead>
            <tr><th>What</th><th>Where it goes</th><th>Why</th></tr>
          </thead>
          <tbody>
            <tr><td>Chats, memory, files, settings, sign-in tokens</td><td>Stay on your Mac</td><td>So Arden can work for you</td></tr>
            <tr><td>Your messages and the context a task needs</td><td>OpenAI, through your own ChatGPT account</td><td>To answer and act</td></tr>
            <tr><td>What a task needs from a connected service</td><td>That service (e.g. Google), directly from your Mac</td><td>To do the task</td></tr>
            <tr><td>Web searches and pages Arden visits</td><td>The search provider and those sites</td><td>To research for you</td></tr>
            <tr><td>Update checks and downloads</td><td>Our software distribution provider</td><td>To keep Arden up to date</td></tr>
            <tr><td>Bug reports you choose to send</td><td>Us, through our hosting and database providers</td><td>To fix problems and reply</td></tr>
          </tbody>
        </table>
      </div>

      <h2>2. Who is responsible</h2>
      <p>
        {OPERATOR} is the controller for bug reports and for this website. Contact: <Mail />.
        For the data on your Mac and your requests to OpenAI, we are neither a controller nor a processor: that data
        never reaches us, and OpenAI processes your requests under your own account.
      </p>

      <h2>3. Information that stays on your Mac</h2>
      <p>
        Your chats, memory pages, files, settings and the sign-in tokens for services you connect are stored on your
        computer. There is no Arden account and no Arden server holding this data. We cannot access it.
      </p>

      <h2>4. Information that leaves your Mac</h2>
      <h3>OpenAI</h3>
      <p>
        To answer and act, Arden sends your messages and the context a task needs — which can include your chats, memory,
        files and data from connected services — to OpenAI through your own ChatGPT account. OpenAI’s{" "}
        <a href="https://openai.com/policies/privacy-policy/">privacy policy</a> applies to that data.
      </p>
      <h3>Connected services and the web</h3>
      <p>
        Services you connect, such as Google, receive what a task needs, directly from your Mac and under their own
        privacy policies. When Arden searches or browses the web, the search provider and the sites it visits see those
        requests and your IP address.
      </p>
      <h3>Updates</h3>
      <p>Arden checks for new versions and downloads updates from our software distribution provider, which sees your IP address.</p>

      <h2>5. Google user data</h2>
      <p>
        If you connect a Google account, you do it through a Google Cloud project that you create and own; Arden walks
        you through the setup. With the access you grant, Arden can read and send Gmail, manage Calendar events, open and
        edit the Docs, Sheets and Drive files you use with it, read file names in Drive, and see your email address. Your
        Google sign-in tokens and project credentials stay on your Mac, and we never receive your Google data.
      </p>
      <p>
        Arden handles Google data under the same rules as the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>’s
        Limited Use requirements: it is used only to do the tasks you ask for, sent only to OpenAI through your own
        account to do them, and never sold, used for advertising, or used to train AI models.
      </p>

      <h2>6. Bug reports</h2>
      <p>Bug reports are optional. Nothing is sent until you press send. A report contains:</p>
      <ul>
        <li>what you write, the category you pick, and your email address if you add one (optional);</li>
        <li>screenshots of the Arden window — one is taken when you open the report form; you can remove it or add up to three — and any notes you pin on them;</li>
        <li>diagnostics: app version, Electron version, platform, processor architecture and operating system version;</li>
        <li>for a “Report problem” sent when Arden can’t start or stops working: what went wrong, and the last 200 lines of Arden’s log on your Mac with keys, tokens, email addresses, your home folder and message text removed. The report lists each of these before you send it, and you can untick any of them.</li>
      </ul>
      <p>
        Screenshots can show other people’s information, such as emails visible in the window. Remove or leave out
        anything you don’t want to send.
      </p>
      <p>
        We don’t store your IP address with a report. A keyed one-way hash of it is stored with the report and used only
        to limit how many reports can be sent per hour. Our host may log IP addresses of requests for a short time as
        part of running the service.
      </p>

      <h2>7. This website</h2>
      <p>
        This site uses no cookies and does not track you across other sites, so it does not respond differently to Do
        Not Track signals. Our host sees your IP address when you visit. We count visits with our host’s privacy-friendly
        analytics: it records the pages viewed, the referring site, and your country, browser, operating system and
        device type, and tells visits apart with a hash of the request that is discarded within 24 hours, so it does
        not identify you or follow you between days. The site’s fonts are served from our own host.
      </p>

      <h2>8. Why we use information, and our legal bases</h2>
      <div className="legal-table">
        <table>
          <thead>
            <tr><th>Purpose</th><th>Information</th><th>Legal basis</th></tr>
          </thead>
          <tbody>
            <tr><td>Fixing the problem you report</td><td>Bug report contents</td><td>Your consent (you choose to send), and our legitimate interest in fixing Arden</td></tr>
            <tr><td>Replying to you</td><td>Your email address</td><td>Your consent</td></tr>
            <tr><td>Limiting report spam</td><td>IP hash</td><td>Our legitimate interest in preventing abuse</td></tr>
            <tr><td>Running this website</td><td>Request logs held by our host</td><td>Our legitimate interest in operating the site</td></tr>
            <tr><td>Understanding how the site is used</td><td>Aggregated visit statistics</td><td>Our legitimate interest in improving the site</td></tr>
          </tbody>
        </table>
      </div>
      <p>
        We do not sell or share personal information, show you ads, or use your information to train AI models. We make
        no automated decisions that have legal or similarly significant effects on you.
      </p>

      <h2>9. Who receives information</h2>
      <p>
        We use a small number of service providers, only to run this website, receive and store bug reports, and
        distribute Arden and its updates: hosting, database and storage, and software distribution providers. They
        process information on our behalf and under our instructions. We do not share information with anyone else,
        unless the law requires it.
      </p>
      <p>OpenAI, Google and other services you connect are your own providers, used under your own accounts.</p>

      <h2>10. International transfers</h2>
      <p>
        Our service providers may process information in the United States and other countries. Where required, those
        transfers rely on safeguards such as the EU Standard Contractual Clauses in our providers’ data processing terms.
      </p>

      <h2>11. Retention</h2>
      <p>
        We keep a bug report, with its IP hash, until the problem it describes is resolved, and then delete it. You can
        ask us to delete a report sooner at any time.
      </p>

      <h2>12. Security</h2>
      <p>
        Bug reports travel over encrypted connections. Screenshots are kept in a private bucket and opened only through
        short-lived links, and access is limited to us. Data on your Mac is protected by your Mac’s own security: keep it
        updated, locked, and consider turning on FileVault.
      </p>

      <h2>13. Your rights</h2>
      <ul>
        <li>Delete everything Arden stores by deleting the <code>~/.arden</code> folder on your Mac.</li>
        <li>Ask us to access, correct or delete a bug report you sent, or to restrict or object to how we use it: <Mail />.</li>
        <li>Where we rely on your consent, you can withdraw it at any time; this does not affect earlier use.</li>
        <li>If you are in the EU or UK, you can complain to your data protection authority — in the EU see the{" "}
          <a href="https://edpb.europa.eu/about-edpb/about-edpb/members_en">EDPB’s list of authorities</a>; in the UK, the{" "}
          <a href="https://ico.org.uk/make-a-complaint/">ICO</a>.</li>
      </ul>

      <h2>14. Children</h2>
      <p>Arden is for people aged 18 and over. We do not knowingly receive information from children.</p>

      <h2>15. Changes</h2>
      <p>
        We will announce material changes on this page and, where we can, in Arden, before they take effect, and update
        the effective date above. New
        uses of Google data will ask for your consent first. Paid cloud features, when they arrive, will come with an
        updated policy.
      </p>

      <h2>16. Contact</h2>
      <p>
        Privacy questions or requests: <Mail />.
      </p>
    </LegalPage>
  );
}
