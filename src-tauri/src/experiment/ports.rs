use serialport::{SerialPortInfo, SerialPortType};

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Port {
    port_name: String,
    description: String,
    kind: &'static str,
    ftdi: bool,
}

// Windows sometimes exposes Bluetooth SPP as SerialPortType::Unknown.
// SERIALCOMM maps live NT device names to COM names without opening any port.
#[cfg(windows)]
fn serial_devices() -> Vec<(String, String)> {
    use winreg::{enums::HKEY_LOCAL_MACHINE, types::FromRegValue, RegKey};
    let Ok(key) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(r"HARDWARE\DEVICEMAP\SERIALCOMM")
    else {
        return Vec::new();
    };
    key.enum_values()
        .filter_map(|entry| {
            let (device, value) = entry.ok()?;
            Some((device, String::from_reg_value(&value).ok()?))
        })
        .collect()
}

#[cfg(not(windows))]
fn serial_devices() -> Vec<(String, String)> {
    Vec::new()
}

fn bluetooth(port: &str, devices: &[(String, String)]) -> bool {
    let port = port.strip_prefix(r"\\.\").unwrap_or(port);
    devices.iter().any(|(device, name)| {
        name.eq_ignore_ascii_case(port)
            && device.to_ascii_lowercase().starts_with(r"\device\bthmodem")
    })
}

pub fn ensure_allowed(port: &str) -> Result<(), String> {
    if bluetooth(port, &serial_devices()) {
        return Err("该端口是蓝牙虚拟串口。请刷新后选择 USB 触发盒。".into());
    }
    Ok(())
}

fn classify(info: SerialPortInfo, devices: &[(String, String)]) -> Port {
    let port_name = info.port_name;
    let (kind, description, ftdi) = match info.port_type {
        SerialPortType::BluetoothPort => ("bluetooth", "蓝牙虚拟串口".into(), false),
        _ if bluetooth(&port_name, devices) => ("bluetooth", "蓝牙虚拟串口".into(), false),
        SerialPortType::UsbPort(usb) => {
            let ftdi = usb.vid == 0x0403;
            let mut description = usb.product.unwrap_or_else(|| "USB 串口".into());
            if ftdi && !description.to_ascii_uppercase().contains("FTDI") {
                description.push_str(" · FTDI");
            }
            ("usb", description, ftdi)
        }
        SerialPortType::PciPort => ("pci", "PCI 串口".into(), false),
        SerialPortType::Unknown => ("unknown", "未识别的串口".into(), false),
    };
    Port {
        port_name,
        kind,
        description,
        ftdi,
    }
}

pub fn list() -> Result<Vec<Port>, String> {
    let devices = serial_devices();
    let ports = serialport::available_ports().map_err(|e| e.to_string())?;
    Ok(ports
        .into_iter()
        .map(|info| classify(info, &devices))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_bluetooth_from_live_device_mapping_not_port_numbers() {
        let mapping = vec![
            (r"\Device\BthModem1".into(), "COM4".into()),
            (r"\Device\VCP0".into(), "COM8".into()),
        ];
        let port = |name: &str| {
            classify(
                SerialPortInfo {
                    port_name: name.into(),
                    port_type: SerialPortType::Unknown,
                },
                &mapping,
            )
        };
        assert_eq!(port("com4").kind, "bluetooth");
        assert!(bluetooth(r"\\.\COM4", &mapping));
        assert_eq!(port("COM8").kind, "unknown");
        assert_eq!(port("COM40").kind, "unknown");
    }

    #[test]
    fn classifies_serialport_variants_without_registry() {
        let port = |port_type| {
            classify(
                SerialPortInfo {
                    port_name: "COM3".into(),
                    port_type,
                },
                &[],
            )
        };
        assert_eq!(port(SerialPortType::BluetoothPort).kind, "bluetooth");
        assert_eq!(port(SerialPortType::PciPort).kind, "pci");
        let ftdi = port(SerialPortType::UsbPort(serialport::UsbPortInfo {
            vid: 0x0403,
            pid: 0x6015,
            serial_number: None,
            manufacturer: None,
            product: None,
        }));
        assert_eq!(ftdi.kind, "usb");
        assert!(ftdi.ftdi);
        assert!(ftdi.description.contains("FTDI"));
    }
}
