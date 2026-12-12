// LCL Accounts — connection settings.
// Fill in the two values from Supabase → Project Settings → API.
// The "anon public" key is meant to be public; NEVER put the service_role key here.
window.LCL_AUTH = {
  url: 'https://irowyqudtcthbgjciguy.supabase.co',
  anonKey: 'sb_publishable_hy_BLGeyceUp1kid2i-sJA_kuqEPirp',   // publishable key (safe in browsers)
  google: false,       // show "Continue with Google" (turn on Google in Supabase → Authentication → Providers)
  idleMinutes: 30,    // auto sign-out after this many minutes with no activity
  defaultCountry: '+971',
  siteUrl: 'https://lcl-create.github.io/lcl-league'
};
// While url/anonKey are empty the page runs in a clearly-labelled DEMO mode (nothing is saved).
