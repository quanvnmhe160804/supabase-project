//@ts-nocheck
import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.38.0'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, DELETE, OPTIONS'
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (req.method !== 'POST' && req.method !== 'DELETE') {
    return new Response(
      JSON.stringify({ error: 'Method not allowed' }),
      { status: 405, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }

  try {
    console.log(`=== DEBUG: Edge Function add-candidate started [${req.method}] ===`)

    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      console.log('No authorization header found')
      return new Response(
        JSON.stringify({ error: 'No authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    console.log('Authorization header found:', authHeader.substring(0, 20) + '...')

    // @ts-ignore
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    // @ts-ignore
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

    if (!supabaseUrl || !supabaseServiceKey) {
      console.log('Missing environment variables:', { hasUrl: !!supabaseUrl, hasKey: !!supabaseServiceKey })
      return new Response(
        JSON.stringify({ error: 'Server configuration error' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey, {
      global: { headers: { Authorization: authHeader } }
    })

    const { data: { user }, error: userError } = await supabase.auth.getUser()

    // Fallback decode sub from JWT
    let userIdFromJwt: string | null = null
    try {
      const token = authHeader.replace('Bearer ', '')
      const payloadPart = token.split('.')[1]
      if (payloadPart) {
        const decoded = JSON.parse(atob(payloadPart.replace(/-/g, '+').replace(/_/g, '/')))
        userIdFromJwt = decoded?.sub ?? null
      }
    } catch (_) { /* ignore */ }

    if (userError) console.log('User getUser error:', userError)

    const effectiveUserId = user?.id ?? userIdFromJwt
    if (!effectiveUserId) {
      console.log('ERROR: Cannot resolve user id from token')
      return new Response(
        JSON.stringify({ error: 'Invalid token', details: 'Cannot resolve user id' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    if (req.method === 'DELETE') {
      let id: string | undefined
      try {
        const body = await req.json().catch(() => ({}))
        id = body?.id
      } catch (_) { /* ignore */ }
      if (!id) {
        const url = new URL(req.url)
        id = url.searchParams.get('id') ?? undefined
      }
      if (!id) {
        return new Response(
          JSON.stringify({ error: 'Missing candidate id' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        )
      }

      console.log('Deleting candidate id:', id, 'by user:', effectiveUserId)

      const { data, error } = await supabase
        .from('candidates')
        .delete()
        .eq('id', id)
        .eq('user_id', effectiveUserId)
        .select()
        .maybeSingle()

      if (error) {
        console.log('Database delete failed:', error)
        return new Response(
          JSON.stringify({ error: 'Failed to delete candidate', details: error.message }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        )
      }

      if (!data) {
        return new Response(
          JSON.stringify({ error: 'Not found or not owned by user' }),
          { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        )
      }

      return new Response(
        JSON.stringify({ success: true, deleted: data }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // POST - create candidate
    const body = await req.json()
    console.log('Request body:', body)

    // Trimmed values for validation and storage
    const fullNameTrimmed = String(body?.full_name ?? '').trim()
    const appliedPositionTrimmed = String(body?.applied_position ?? '').trim()
    const statusTrimmed = String(body?.status ?? '').trim()
    const resumeUrlTrimmed = String(body?.resume_url ?? '').trim()

    if (!fullNameTrimmed || !appliedPositionTrimmed || !statusTrimmed || !resumeUrlTrimmed) {
      const missingFields: string[] = []
      if (!fullNameTrimmed) missingFields.push('full_name (blank)')
      if (!appliedPositionTrimmed) missingFields.push('applied_position (blank)')
      if (!statusTrimmed) missingFields.push('status (blank)')
      if (!resumeUrlTrimmed) missingFields.push('resume_url (blank)')

      console.log('Validation failed - blank after trim:', missingFields)
      return new Response(
        JSON.stringify({ error: 'Missing required fields', missing: missingFields }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const candidateData = {
      user_id: String(effectiveUserId),
      full_name: fullNameTrimmed,
      applied_position: appliedPositionTrimmed,
      status: statusTrimmed,
      resume_url: resumeUrlTrimmed
    }

    console.log('Inserting candidate data:', candidateData)

    const { data, error } = await supabase
      .from('candidates')
      .insert([candidateData])
      .select()
      .single()

    if (error) {
      console.log('Database insert failed:', error)
      return new Response(
        JSON.stringify({ error: 'Failed to create candidate', details: error.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const responseData = { success: true, candidate: data, message: 'Candidate created successfully', user_id: candidateData.user_id }

    return new Response(JSON.stringify(responseData), { status: 201, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

  } catch (error: any) {
    console.log('Unexpected error:', error)
    return new Response(
      JSON.stringify({ error: 'Internal server error', details: error?.message ?? String(error) }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})