//! Small numeric helpers that reproduce numpy / Python `statistics` closely enough
//! that results agree with analyze.py after its rounding (usually to the last bit).

/// numpy's pairwise summation (what `np.sum` / `np.mean` use for float arrays).
pub fn np_sum(a: &[f64]) -> f64 {
    const BLOCK: usize = 128;
    let n = a.len();
    if n < 8 {
        let mut res = 0.0;
        for &v in a {
            res += v;
        }
        res
    } else if n <= BLOCK {
        let mut r = [0.0f64; 8];
        r.copy_from_slice(&a[..8]);
        let mut i = 8;
        while i < n - (n % 8) {
            for k in 0..8 {
                r[k] += a[i + k];
            }
            i += 8;
        }
        let mut res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
        while i < n {
            res += a[i];
            i += 1;
        }
        res
    } else {
        let mut n2 = n / 2;
        n2 -= n2 % 8;
        np_sum(&a[..n2]) + np_sum(&a[n2..])
    }
}

pub fn np_mean(a: &[f64]) -> f64 {
    if a.is_empty() {
        f64::NAN
    } else {
        np_sum(a) / a.len() as f64
    }
}

/// `np.std(a, ddof=…)`.
pub fn np_std(a: &[f64], ddof: usize) -> f64 {
    let n = a.len();
    if n <= ddof {
        return f64::NAN;
    }
    let m = np_mean(a);
    let sq: Vec<f64> = a.iter().map(|&x| (x - m) * (x - m)).collect();
    (np_sum(&sq) / (n - ddof) as f64).sqrt()
}

fn sorted(a: &[f64]) -> Vec<f64> {
    let mut v = a.to_vec();
    v.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
    v
}

/// `np.median` (and `statistics.median`, same for floats).
pub fn median(a: &[f64]) -> f64 {
    let n = a.len();
    if n == 0 {
        return f64::NAN;
    }
    let s = sorted(a);
    if n % 2 == 1 {
        s[n / 2]
    } else {
        (s[n / 2 - 1] + s[n / 2]) / 2.0
    }
}

/// `np.percentile(a, q)` with numpy's default linear method.
pub fn percentile(a: &[f64], q: f64) -> f64 {
    let n = a.len();
    if n == 0 {
        return f64::NAN;
    }
    let s = sorted(a);
    let idx = q / 100.0 * (n as f64 - 1.0);
    let lo = idx.floor();
    let t = idx - lo;
    let lo = lo as usize;
    let hi = (lo + 1).min(n - 1);
    let (av, bv) = (s[lo], s[hi]);
    let diff = bv - av;
    // numpy's _lerp
    if t >= 0.5 {
        bv - diff * (1.0 - t)
    } else {
        av + diff * t
    }
}

/// Shewchuk / `math.fsum`: the correctly rounded sum.
pub fn fsum(a: &[f64]) -> f64 {
    let mut partials: Vec<f64> = Vec::new();
    for &x0 in a {
        let mut x = x0;
        let mut i = 0;
        for j in 0..partials.len() {
            let mut y = partials[j];
            if x.abs() < y.abs() {
                std::mem::swap(&mut x, &mut y);
            }
            let hi = x + y;
            let lo = y - (hi - x);
            if lo != 0.0 {
                partials[i] = lo;
                i += 1;
            }
            x = hi;
        }
        partials.truncate(i);
        partials.push(x);
    }
    partials.iter().rev().fold(0.0, |acc, &p| acc + p)
}

/// `statistics.fmean`.
pub fn fmean(a: &[f64]) -> f64 {
    fsum(a) / a.len() as f64
}

/// `statistics.stdev` (sample) / `pstdev` (population). Python computes these with
/// exact fractions; a compensated two-pass gets the same double in practice.
pub fn stdev(a: &[f64], population: bool) -> f64 {
    let n = a.len();
    if n < if population { 1 } else { 2 } {
        return f64::NAN;
    }
    let m = fmean(a);
    let sq: Vec<f64> = a.iter().map(|&x| (x - m) * (x - m)).collect();
    let corr = fsum(&a.iter().map(|&x| x - m).collect::<Vec<_>>());
    let ss = fsum(&sq) - corr * corr / n as f64;
    (ss / (n - if population { 0 } else { 1 }) as f64).sqrt()
}

/// `np.interp(x, xp, fp)` for one x (xp ascending).
pub fn interp(x: f64, xp: &[f64], fp: &[f64]) -> f64 {
    let n = xp.len();
    if n == 0 {
        return f64::NAN;
    }
    if x <= xp[0] {
        return fp[0];
    }
    if x >= xp[n - 1] {
        return fp[n - 1];
    }
    // last j with xp[j] <= x
    let j = xp.partition_point(|&v| v <= x) - 1;
    let slope = (fp[j + 1] - fp[j]) / (xp[j + 1] - xp[j]);
    slope * (x - xp[j]) + fp[j]
}

/// `np.searchsorted(a, x)` (side="left").
pub fn searchsorted(a: &[f64], x: f64) -> usize {
    a.partition_point(|&v| v < x)
}

/// Python's `round(x, nd)`: round half to even on the exact binary value.
pub fn py_round(x: f64, nd: usize) -> f64 {
    if !x.is_finite() {
        return x;
    }
    format!("{:.*}", nd, x).parse().unwrap_or(x)
}

/// analyze.py's `clean`: round to 2 decimals; NaN/inf/None → None.
pub fn clean(v: Option<f64>) -> Option<f64> {
    match v {
        Some(x) if x.is_finite() => Some(py_round(x, 2)),
        _ => None,
    }
}

pub fn hz_to_st(hz: f64) -> f64 {
    12.0 * (hz / 100.0).log2()
}

/// least-squares slope of y on x (np.polyfit(x, y, 1)[0])
pub fn slope(x: &[f64], y: &[f64]) -> f64 {
    let mx = np_mean(x);
    let my = np_mean(y);
    let mut sxy = 0.0;
    let mut sxx = 0.0;
    for (a, b) in x.iter().zip(y) {
        sxy += (a - mx) * (b - my);
        sxx += (a - mx) * (a - mx);
    }
    sxy / sxx
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rounding_like_python() {
        assert_eq!(py_round(2.675, 2), 2.67);
        assert_eq!(py_round(0.125, 2), 0.12);
        assert_eq!(py_round(0.375, 2), 0.38);
        assert_eq!(py_round(-1.25, 1), -1.2);
    }
    #[test]
    fn percentile_like_numpy() {
        let v = [1.0, 2.0, 3.0, 4.0];
        assert_eq!(percentile(&v, 25.0), 1.75);
        assert_eq!(percentile(&v, 50.0), 2.5);
    }
}
