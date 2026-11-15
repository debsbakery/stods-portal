export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { checkAdmin } from '@/lib/auth'
import { calculateShift } from '@/lib/services/shift-calculator'

const ALLOWED_SECTIONS = [1, 2, 3] as const

function calendarDayType(workDate: string) {
  const dow = new Date(`${workDate}T00:00:00Z`).getUTCDay()
  return dow === 0 ? 'sunday' : dow === 6 ? 'saturday' : 'normal'
}

function isValidDate(date: Date) {
  return Number.isFinite(date.getTime())
}

function insertErrorResponse(error: { code?: string; message: string }) {
  if (error.code === '23505') {
    return NextResponse.json(
      {
        error:
          'This shift conflicts with an existing entry. Refresh the shift list ' +
          'and check whether it was already saved before trying again.',
      },
      { status: 409 }
    )
  }

  console.error('[manual shift] insert error:', error)

  return NextResponse.json(
    { error: 'Unable to save the shift. Please try again.' },
    { status: 500 }
  )
}

export async function POST(request: NextRequest) {
  if (!(await checkAdmin())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body

  try {
    body = await request.json()
  } catch {
    return NextResponse.json(
      { error: 'Invalid request body' },
      { status: 400 }
    )
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json(
      { error: 'Invalid request body' },
      { status: 400 }
    )
  }

  const {
    staff_id,
    work_date,
    clock_in_time,
    clock_out_time,
    department,
    reason,
    force_out,
    shift_id,
  } = body

  const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/

  if (
    (clock_in_time != null &&
      (typeof clock_in_time !== 'string' ||
        !timePattern.test(clock_in_time))) ||
    (clock_out_time != null &&
      clock_out_time !== '' &&
      (typeof clock_out_time !== 'string' ||
        !timePattern.test(clock_out_time)))
  ) {
    return NextResponse.json(
      { error: 'Times must use HH:mm format, for example 17:00.' },
      { status: 400 }
    )
  }

  const supabase = createAdminClient()

  // ------------------------------------------------------------
  // Force clock-out on an existing open shift.
  // ------------------------------------------------------------
  if (force_out) {
    if (!shift_id || !clock_out_time) {
      return NextResponse.json(
        { error: 'shift_id and clock_out_time are required for force clock-out.' },
        { status: 400 }
      )
    }

    const { data: openShift, error: lookupErr } = await supabase
      .from('shifts')
      .select(
        '*, staff:staff_id(employment_type, break_minutes, primary_department, base_hourly_rate, saturday_rate, sunday_rate, public_holiday_rate, public_holiday_multiplier, overtime_threshold_hours, overtime_multiplier, double_time_threshold_hours, double_time_multiplier, salary_weekly, salary_hours_per_week, super_rate_percent, true_hourly_cost)'
      )
      .eq('id', shift_id)
      .maybeSingle()

    if (lookupErr) {
      console.error('[force clock-out] lookup error:', lookupErr)
      return NextResponse.json(
        { error: 'Unable to load the shift.' },
        { status: 500 }
      )
    }

    if (!openShift) {
      return NextResponse.json(
        { error: 'Shift not found' },
        { status: 404 }
      )
    }

    if (openShift.effective_end) {
      return NextResponse.json(
        { error: 'This shift is already clocked out. Refresh the shift list.' },
        { status: 409 }
      )
    }

    if (!openShift.effective_start) {
      return NextResponse.json(
        { error: 'The shift has no clock-in time.' },
        { status: 400 }
      )
    }

    const effectiveStart = new Date(openShift.effective_start)
    const effectiveEnd = new Date(
      `${openShift.work_date}T${clock_out_time}:00+10:00`
    )

    if (!isValidDate(effectiveStart) || !isValidDate(effectiveEnd)) {
      return NextResponse.json(
        { error: 'Invalid shift date or time.' },
        { status: 400 }
      )
    }

    if (effectiveEnd <= effectiveStart) {
      return NextResponse.json(
        { error: 'Clock out must be after clock in' },
        { status: 400 }
      )
    }

    const grossMins = Math.round(
      (effectiveEnd.getTime() - effectiveStart.getTime()) / 60000
    )

    // Preserve the existing break rule.
    const staffBreakMins = Number(openShift.staff?.break_minutes ?? 0)
    const breakMins =
      openShift.section === 1 && grossMins >= 300 ? staffBreakMins : 0

    const dayType =
      openShift.day_type === 'public_holiday'
        ? 'public_holiday'
        : calendarDayType(openShift.work_date)

    let calc: ReturnType<typeof calculateShift> | null = null

    try {
      calc = calculateShift({
        effectiveStart,
        effectiveEnd,
        breakMinutes: breakMins,
        employmentType:
          openShift.employment_type ?? openShift.staff?.employment_type,
        dayType,
        baseHourlyRate:
          openShift.applicable_rate ?? openShift.staff?.base_hourly_rate,
        saturdayRate: openShift.staff?.saturday_rate,
        sundayRate: openShift.staff?.sunday_rate,
        publicHolidayRate: openShift.staff?.public_holiday_rate,
        publicHolidayMultiplier:
          openShift.staff?.public_holiday_multiplier,
        overtimeThresholdHours:
          openShift.staff?.overtime_threshold_hours,
        overtimeMultiplier: openShift.staff?.overtime_multiplier,
        doubleTimeThresholdHours:
          openShift.staff?.double_time_threshold_hours,
        doubleTimeMultiplier: openShift.staff?.double_time_multiplier,
        salaryWeekly: openShift.staff?.salary_weekly,
        salaryHoursPerWeek: openShift.staff?.salary_hours_per_week,
        superRatePercent: openShift.staff?.super_rate_percent,
        trueHourlyCost: openShift.staff?.true_hourly_cost,
      })
    } catch (e) {
      console.error('[force clock-out] calc error:', e)
    }

    const paidMins =
      calc?.paidMinutes ?? Math.max(0, grossMins - breakMins)
    const paidHours =
      calc?.paidHours ?? Math.round((paidMins / 60) * 100) / 100

    const { data: clockOutEvent, error: eventErr } = await supabase
      .from('clock_events')
      .insert({
        staff_id: openShift.staff_id,
        roster_entry_id: openShift.roster_entry_id ?? null,
        event_type: 'clock_out',
        raw_time: effectiveEnd.toISOString(),
        paid_time: effectiveEnd.toISOString(),
        snap_reason: `admin_force_out: ${reason ?? ''}`.trim(),
        gps_valid: false,
        trust_score: 100,
        flags: ['admin_override'],
      })
      .select()
      .single()

    if (eventErr || !clockOutEvent) {
      console.error('[force clock-out] event error:', eventErr)
      return NextResponse.json(
        { error: 'Unable to record the clock-out event. Shift not changed.' },
        { status: 500 }
      )
    }

    const { data: updatedShift, error: updateErr } = await supabase
      .from('shifts')
      .update({
        effective_end: effectiveEnd.toISOString(),
        gross_minutes: calc?.grossMinutes ?? grossMins,
        break_minutes: calc?.breakMinutes ?? breakMins,
        paid_minutes: calc?.paidMinutes ?? paidMins,
        paid_hours: calc?.paidHours ?? paidHours,
        applicable_rate: calc?.applicableRate ?? openShift.applicable_rate,
        standard_hours: calc?.standardHours ?? null,
        standard_pay: calc?.standardPay ?? null,
        overtime_hours: calc?.overtimeHours ?? null,
        overtime_pay: calc?.overtimePay ?? null,
        gross_pay: calc?.grossPay ?? null,
        super_amount: calc?.superAmount ?? null,
        leave_loading_amount: calc?.leaveLoadingAmount ?? null,
        true_shift_cost: calc?.trueShiftCost ?? null,
        day_type: dayType,
        clock_out_id: clockOutEvent.id,
        status: 'pending',
        manager_note:
          `Admin force clock-out at ${clock_out_time}: ${reason ?? ''}`.trim(),
      })
      .eq('id', shift_id)
      .is('effective_end', null)
      .select('id')
      .maybeSingle()

    if (updateErr || !updatedShift) {
      // Best-effort cleanup of this request's unused event.
      // These separate API operations are not a database transaction.
      const { error: cleanupErr } = await supabase
        .from('clock_events')
        .delete()
        .eq('id', clockOutEvent.id)

      if (cleanupErr) {
        console.error('[force clock-out] event cleanup error:', cleanupErr)
      }

      if (updateErr) {
        console.error('[force clock-out] update error:', updateErr)
      }

      return NextResponse.json(
        {
          error: updateErr
            ? 'Unable to update the shift. Refresh and check its status.'
            : 'Another request already clocked out this shift. Refresh the list.',
        },
        { status: updateErr ? 500 : 409 }
      )
    }

    let warning: string | undefined

    if (openShift.roster_entry_id) {
      const { error: rosterUpdateErr } = await supabase
        .from('roster_entries')
        .update({ status: 'completed' })
        .eq('id', openShift.roster_entry_id)

      if (rosterUpdateErr) {
        console.error('[force clock-out] roster update error:', rosterUpdateErr)
        warning =
          'Clock-out saved, but the roster status could not be updated.'
      }
    }

    return NextResponse.json({
      success: true,
      paid_hours: paidHours,
      ...(warning ? { warning } : {}),
    })
  }

  // ------------------------------------------------------------
  // Manual clock-in or completed manual shift.
  // ------------------------------------------------------------
  if (!staff_id || !work_date || !clock_in_time) {
    return NextResponse.json(
      { error: 'staff_id, work_date, clock_in_time required' },
      { status: 400 }
    )
  }

  if (
    typeof work_date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(work_date)
  ) {
    return NextResponse.json(
      { error: 'work_date must use YYYY-MM-DD format.' },
      { status: 400 }
    )
  }

  const dateCheck = new Date(`${work_date}T00:00:00Z`)

  if (
    !isValidDate(dateCheck) ||
    dateCheck.toISOString().slice(0, 10) !== work_date
  ) {
    return NextResponse.json(
      { error: 'Invalid work date.' },
      { status: 400 }
    )
  }

  const effectiveStart = new Date(
    `${work_date}T${clock_in_time}:00+10:00`
  )
  const effectiveEnd = clock_out_time
    ? new Date(`${work_date}T${clock_out_time}:00+10:00`)
    : null

  if (
    !isValidDate(effectiveStart) ||
    (effectiveEnd && !isValidDate(effectiveEnd))
  ) {
    return NextResponse.json(
      { error: 'Invalid shift date or time.' },
      { status: 400 }
    )
  }

  if (effectiveEnd && effectiveEnd <= effectiveStart) {
    return NextResponse.json(
      { error: 'Clock out must be after clock in' },
      { status: 400 }
    )
  }

  const { data: staff, error: staffErr } = await supabase
    .from('staff')
    .select('*')
    .eq('id', staff_id)
    .maybeSingle()

  if (staffErr) {
    console.error('[manual shift] staff lookup error:', staffErr)
    return NextResponse.json(
      { error: 'Unable to load staff details.' },
      { status: 500 }
    )
  }

  if (!staff) {
    return NextResponse.json(
      { error: 'Staff not found' },
      { status: 404 }
    )
  }

  // IMPORTANT: inspect actual occupied sections, not the shift count.
  const { data: existingRows, error: existingErr } = await supabase
    .from('shifts')
    .select('id, section, roster_entry_id, effective_start, effective_end')
    .eq('staff_id', staff_id)
    .eq('work_date', work_date)

  if (existingErr) {
    console.error('[manual shift] existing shifts error:', existingErr)
    return NextResponse.json(
      { error: 'Unable to check existing shifts. Nothing saved.' },
      { status: 500 }
    )
  }

  const existing = existingRows ?? []

  // Avoid saving the same clock-in twice into different sections.
  const sameStart = existing.some(
    (shift) =>
      shift.effective_start &&
      new Date(shift.effective_start).getTime() === effectiveStart.getTime()
  )

  if (sameStart) {
    return NextResponse.json(
      {
        error:
          'A shift already exists with this clock-in time. ' +
          'Refresh the list and edit the existing shift instead.',
      },
      { status: 409 }
    )
  }

  const usedSections = new Set<number>(
    existing
      .filter((shift) => shift.section != null)
      .map((shift) => Number(shift.section))
  )

  const usedRosterIds = new Set<string>(
    existing
      .filter((shift) => shift.roster_entry_id != null)
      .map((shift) => String(shift.roster_entry_id))
  )

  const freeSections = ALLOWED_SECTIONS.filter(
    (section) => !usedSections.has(section)
  )

  if (freeSections.length === 0) {
    return NextResponse.json(
      {
        error:
          'All three shift sections are already occupied for this employee ' +
          'on this date. Review the existing shifts before adding another.',
      },
      { status: 409 }
    )
  }

  const { data: rosterRows, error: rosterErr } = await supabase
    .from('roster_entries')
    .select('*')
    .eq('staff_id', staff_id)
    .eq('work_date', work_date)
    .neq('status', 'rostered_off')
    .order('section', { ascending: true })

  if (rosterErr) {
    console.error('[manual shift] roster lookup error:', rosterErr)
    return NextResponse.json(
      { error: 'Unable to check roster entries. Nothing saved.' },
      { status: 500 }
    )
  }

  const rosterEntries = rosterRows ?? []

  // A roster entry is eligible only if its section AND roster link are free.
  const eligibleRosterEntries = rosterEntries.filter((entry) => {
    const section = Number(entry.section)

    return (
      entry.section != null &&
      ALLOWED_SECTIONS.some((allowed) => allowed === section) &&
      !usedSections.has(section) &&
      !usedRosterIds.has(String(entry.id)) &&
      (!department || entry.department === department)
    )
  })

  // Without roster time-field definitions, do not guess between multiple
  // eligible roster entries and attach the wrong rates or roster link.
  if (eligibleRosterEntries.length > 1) {
    return NextResponse.json(
      {
        error:
          'Multiple unused roster entries match this date and department. ' +
          'Use the specific roster entry workflow rather than linking one automatically.',
      },
      { status: 409 }
    )
  }

  const rosterEntry = eligibleRosterEntries[0] ?? null

  // If no roster is selected, avoid consuming a section reserved by another
  // unlinked roster entry (for example, one in a different department).
  const reservedSections = new Set<number>(
    rosterEntries
      .filter(
        (entry) =>
          entry.section != null &&
          !usedRosterIds.has(String(entry.id))
      )
      .map((entry) => Number(entry.section))
  )

  const section = rosterEntry
    ? Number(rosterEntry.section)
    : freeSections.find((candidate) => !reservedSections.has(candidate))

  if (section == null) {
    return NextResponse.json(
      {
        error:
          'The remaining sections are assigned to other roster entries. ' +
          'Review the roster or select the matching department before saving.',
      },
      { status: 409 }
    )
  }

  const dept =
    department || rosterEntry?.department || staff.primary_department

  // Retain the existing roster-based public holiday signal for the date,
  // even when the original roster entry is already linked to another shift.
  const isPublicHoliday = rosterEntries.some(
    (entry) => entry.day_type === 'public_holiday'
  )

  const dayType = isPublicHoliday
    ? 'public_holiday'
    : calendarDayType(work_date)

  // ------------------------------------------------------------
  // Clock-in only: create an open shift.
  // ------------------------------------------------------------
  if (!effectiveEnd) {
    const { data: shift, error: insertErr } = await supabase
      .from('shifts')
      .insert({
        staff_id,
        roster_entry_id: rosterEntry?.id ?? null,
        work_date,
        section,
        department: dept,
        employment_type: staff.employment_type,
        day_type: dayType,
        effective_start: effectiveStart.toISOString(),
        effective_end: null,
        gross_minutes: 0,
        break_minutes: 0,
        paid_minutes: 0,
        paid_hours: 0,
        status: 'pending',
        manager_note: `Manual clock-in: ${reason ?? 'QR scan failed'}`,
      })
      .select()
      .single()

    // Do not automatically retry with another section: that could turn
    // a double-click or concurrent save into a duplicate payroll entry.
    if (insertErr) return insertErrorResponse(insertErr)

    return NextResponse.json({
      success: true,
      shift,
      clock_in_only: true,
    })
  }

  // ------------------------------------------------------------
  // Full manual shift: clock-in and clock-out.
  // ------------------------------------------------------------
  const grossMins = Math.round(
    (effectiveEnd.getTime() - effectiveStart.getTime()) / 60000
  )

  // Preserve the existing section-based break rule.
  const staffBreakMins = Number(staff.break_minutes ?? 0)
  const breakMins =
    section === 1 && grossMins >= 300 ? staffBreakMins : 0

  let calc: ReturnType<typeof calculateShift> | null = null

  try {
    calc = calculateShift({
      effectiveStart,
      effectiveEnd,
      breakMinutes: breakMins,
      employmentType: staff.employment_type,
      dayType,
      baseHourlyRate:
        rosterEntry?.base_hourly_rate ?? staff.base_hourly_rate,
      saturdayRate:
        rosterEntry?.saturday_rate ?? staff.saturday_rate,
      sundayRate:
        rosterEntry?.sunday_rate ?? staff.sunday_rate,
      publicHolidayRate:
        rosterEntry?.public_holiday_rate ?? staff.public_holiday_rate,
      publicHolidayMultiplier:
        rosterEntry?.public_holiday_multiplier ??
        staff.public_holiday_multiplier,
      overtimeThresholdHours:
        rosterEntry?.overtime_threshold_hours ??
        staff.overtime_threshold_hours,
      overtimeMultiplier:
        rosterEntry?.overtime_multiplier ?? staff.overtime_multiplier,
      doubleTimeThresholdHours:
        rosterEntry?.double_time_threshold_hours ??
        staff.double_time_threshold_hours,
      doubleTimeMultiplier:
        rosterEntry?.double_time_multiplier ?? staff.double_time_multiplier,
      salaryWeekly:
        rosterEntry?.salary_weekly ?? staff.salary_weekly,
      salaryHoursPerWeek:
        rosterEntry?.salary_hours_per_week ?? staff.salary_hours_per_week,
      superRatePercent:
        rosterEntry?.super_rate_percent ?? staff.super_rate_percent,
      trueHourlyCost:
        rosterEntry?.true_hourly_cost ?? staff.true_hourly_cost,
    })
  } catch (e) {
    console.error('[manual shift] calc error:', e)

    // Do not approve a new completed shift with failed pay calculations.
    return NextResponse.json(
      {
        error:
          'Pay calculation failed. Nothing saved. Check the staff rates ' +
          'and payroll settings before trying again.',
      },
      { status: 500 }
    )
  }

  const { data: shift, error: insertErr } = await supabase
    .from('shifts')
    .insert({
      staff_id,
      roster_entry_id: rosterEntry?.id ?? null,
      work_date,
      section,
      department: dept,
      employment_type: staff.employment_type,
      day_type: dayType,
      effective_start: effectiveStart.toISOString(),
      effective_end: effectiveEnd.toISOString(),
      gross_minutes: calc?.grossMinutes ?? grossMins,
      break_minutes: calc?.breakMinutes ?? breakMins,
      paid_minutes:
        calc?.paidMinutes ?? Math.max(0, grossMins - breakMins),
      paid_hours:
        calc?.paidHours ??
        Math.round((Math.max(0, grossMins - breakMins) / 60) * 100) / 100,
      applicable_rate:
        calc?.applicableRate ??
        rosterEntry?.base_hourly_rate ??
        staff.base_hourly_rate,
      standard_hours: calc?.standardHours ?? null,
      standard_pay: calc?.standardPay ?? null,
      overtime_hours: calc?.overtimeHours ?? null,
      overtime_rate: calc?.overtimeRate ?? null,
      overtime_pay: calc?.overtimePay ?? null,
      gross_pay: calc?.grossPay ?? null,
      super_amount: calc?.superAmount ?? null,
      leave_loading_amount: calc?.leaveLoadingAmount ?? null,
      true_shift_cost: calc?.trueShiftCost ?? null,
      true_hourly_cost:
        rosterEntry?.true_hourly_cost ?? staff.true_hourly_cost,
      is_salary: calc?.isSalary ?? false,
      salary_daily_cost: calc?.salaryDailyCost ?? null,
      status: 'approved',
      manager_note:
        `Manual entry: ${reason ?? 'Forgot to clock in/out'}`,
    })
    .select()
    .single()

  if (insertErr) return insertErrorResponse(insertErr)

  return NextResponse.json({ success: true, shift })
}