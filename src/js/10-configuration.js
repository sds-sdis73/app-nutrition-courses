// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const APP_NAME = 'Tribu';
// À incrémenter à chaque publication, avec la même valeur dans version.json.
const APP_VERSION = '2026-12-12.1';
const SUPABASE_URL = 'https://svugddkrptqpjmywhorb.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN2dWdkZGtycHRxcGpteXdob3JiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI5MjU5NDgsImV4cCI6MjEwODUwMTk0OH0.63RETgf7rbVMquGV-7ooY3qn-Qf31uVCA3ZBfqBvFcI';
const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
// Onglet affiché à l'ouverture et quand une adresse ne correspond à aucun écran (ancien « Aujourd'hui » compris).
const ECRAN_OUVERTURE = 'accueil';
